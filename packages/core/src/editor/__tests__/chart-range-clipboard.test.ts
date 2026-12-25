// A selection that holds a chart (`w:drawing`, CT_Drawing, ECMA-376 Part 1 §17.3.3.9) with
// other content copies, cuts, and pastes as one fragment. The fragment carries the chart part
// (§14.2.1) and each part it reaches, and the paste gives the chart parts of its own.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  chartexDocx,
  classicBarChartSpace,
  waterfallChartSpace,
} from '../../store/__tests__/chartex-fixture.ts';
import { binaryPartBytes } from '../../store/package/chart-edit/data.ts';
import { readOoxmlPackage, type OoxmlPackage } from '../../store/package/ooxml-package.ts';
import type { OoxmlElement, OoxmlNode } from '../../store/package/ooxml-tree.ts';
import { resolveRelationship } from '../../store/package/relationships.ts';
import { paragraphTextOf } from '../../store/store/tree-ops.ts';
import { shownClipboardRefusal } from '../clipboard-refusal-display.ts';
import { pasteHtmlHoldsDrawing } from '../drawing-paste-target.ts';
import { fragmentFromHtml } from '../clipboard-fragment-codec.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import {
  DRAWING_PASTE_FAILED_REASON,
  TEXT_BOX_PICTURE_PASTE_REASON,
} from '../surface-drawing-clipboard.ts';
import { savedDocumentXml } from './drawing-image-paste-fixture.ts';
import { body, bytesOf, selectFirstDrawing, TEXT_BOX } from './drawing-paste-fixture.ts';
import { selectCellRectangle } from './paginated-surface-fixtures.ts';
import { stubReviewModule } from './review-test-module.ts';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PACKAGE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/package';
const WORKBOOK = new Uint8Array([80, 75, 3, 4, 1, 2, 3, 4, 5]);

type ChartShape = 'classic' | 'chartex' | 'chartex with a fallback';
const SHAPES: readonly ChartShape[] = ['classic', 'chartex', 'chartex with a fallback'];

/** `Before`, a paragraph `A`, chart, `Z`, and `After`. A classic chart embeds a workbook. */
function chartDocument(shape: ChartShape): Uint8Array {
  const classic = shape === 'classic';
  const space = classic
    ? classicBarChartSpace().replace(
        '</c:chartSpace>',
        '<c:externalData r:id="rId9"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>'
      )
    : waterfallChartSpace();
  const files = unzipSync(
    chartexDocx(space, { classic, alternateContent: shape === 'chartex with a fallback' })
  );
  const edit = (name: string, change: (xml: string) => string) => {
    files[name] = strToU8(change(strFromU8(files[name]!)));
  };
  const line = (value: string) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;
  edit('word/document.xml', (xml) =>
    xml
      .replace('<w:p><w:r>', `${line('Before')}<w:p><w:r><w:t>A</w:t></w:r><w:r>`)
      .replace('</w:r></w:p><w:sectPr/>', `</w:r><w:r><w:t>Z</w:t></w:r></w:p>${line('After')}`)
  );
  if (classic) {
    files['word/embeddings/Book1.xlsx'] = WORKBOOK;
    edit('[Content_Types].xml', (xml) =>
      xml.replace('<Override', `<Default Extension="xlsx" ContentType="${XLSX}"/><Override`)
    );
    edit('word/charts/_rels/chart1.xml.rels', (xml) =>
      xml.replace(
        '</Relationships>',
        `<Relationship Id="rId9" Type="${PACKAGE_REL}" Target="../embeddings/Book1.xlsx"/></Relationships>`
      )
    );
  }
  return zipSync(files);
}

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function mount(bytes: Uint8Array): DocxEditorInstance {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: bytes,
    author: 'Reviewer',
    modules: [stubReviewModule()],
  });
  editors.push(editor);
  if (!editor.surface) throw new Error('surface failed to mount');
  return editor;
}

const packageOf = (editor: DocxEditorInstance) => editor.surface!.session.currentPackage();
const texts = (editor: DocxEditorInstance) => {
  const { session } = editor.surface!;
  return session.paragraphIds().map((id) => paragraphTextOf(session.part(), id) ?? '');
};

/** Each chart that a story part names: its part, and every part the chart part names. */
function charts(pkg: OoxmlPackage, owner = pkg.mainDocumentPart) {
  const targets = (part: string) =>
    new Map(
      (pkg.relationships.get(part) ?? []).map((record) => {
        const resolved = resolveRelationship(record);
        return [
          record.id,
          resolved.mode === 'Internal' && resolved.target.ok ? resolved.target.partName : null,
        ];
      })
    );
  const named = targets(owner);
  const found: { part: string; root: OoxmlElement; reaches: (string | null)[] }[] = [];
  const walk = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.localName === 'chart') {
      const id = node.attributes.find((attribute) => attribute.localName === 'id')!.value;
      const part = named.get(id)!;
      found.push({ part, root: pkg.parts.get(part)!.root, reaches: [...targets(part).values()] });
    }
    node.children.forEach(walk);
  };
  walk(pkg.parts.get(owner)!.root);
  return found;
}

function selectAll(editor: DocxEditorInstance): void {
  expect(editor.exec({ type: 'selectAll' }).ok).toBe(true);
}

function copyAll(editor: DocxEditorInstance) {
  selectAll(editor);
  const { text, html, reason } = editor.surface!.copyFlavours();
  expect(reason).toBeUndefined();
  expect(editor.snapshot().lastRejection).toBeNull();
  return { text, html: html! };
}

function caretAtEnd(editor: DocxEditorInstance): void {
  const { session } = editor.surface!;
  const paragraphId = session.paragraphIds().at(-1)!;
  const at = { paragraphId, offset: paragraphTextOf(session.part(), paragraphId)!.length };
  editor.surface!.setSelection({ anchor: at, head: at });
}

async function saved(editor: DocxEditorInstance): Promise<OoxmlPackage> {
  const read = readOoxmlPackage(new Uint8Array(await editor.save()));
  if (!read.ok) throw new Error(read.reason);
  return read.package;
}

describe('Select All with a chart', () => {
  for (const owner of ['tbl', 'tc', 'sdt']) {
    test(`a partial cut keeps the chart prefix inherited from w:${owner}`, async () => {
      const files = unzipSync(chartDocument('chartex with a fallback'));
      const main = 'word/document.xml';
      const xml = strFromU8(files[main]!);
      const binding = xml.match(/xmlns:cx1="[^"]+"/)![0];
      const [start, end] =
        owner === 'sdt'
          ? ['<w:sdt><w:sdtPr/><w:sdtContent>', '</w:sdtContent></w:sdt>']
          : [
              '<w:tbl><w:tblGrid><w:gridCol w:w="8400"/></w:tblGrid><w:tr><w:tc>',
              '</w:tc></w:tr></w:tbl>',
            ];
      files[main] = strToU8(
        xml
          .replace(binding, '')
          .replace(
            '<w:body>',
            '<w:body>' + start.replace(`<w:${owner}>`, `<w:${owner} ${binding}>`)
          )
          .replace('</w:body>', end + '<w:p/></w:body>')
      );
      const source = mount(zipSync(files));
      const surface = source.surface!;
      const paragraphId = surface.session.paragraphIds()[1]!;
      surface.setSelection({
        anchor: { paragraphId, offset: 1 },
        head: { paragraphId, offset: 2 },
      });
      expect(source.exec({ type: 'copy' }).ok).toBe(true);
      const { text, html } = surface.copyFlavours();
      expect(source.exec({ type: 'cut' }).ok).toBe(true);
      expect(charts(packageOf(source))).toHaveLength(0);
      const target = mount(bytesOf(body('')));
      caretAtEnd(target);
      expect(target.surface!.pasteRich(text, html)).toBe(true);
      expect(charts(await saved(target))).toHaveLength(1);
      expect(await savedDocumentXml(target)).toContain('2015/9/8/chartex');
      surface.undo();
      expect(charts(packageOf(source))).toHaveLength(1);
    });
  }

  for (const destination of ['body', 'text box']) {
    test(`cut and paste keeps a wrapped chart in a ${destination} without its source prefixes`, async () => {
      const source = mount(chartDocument('chartex with a fallback'));
      const { text, html } = copyAll(source);
      expect(pasteHtmlHoldsDrawing(html)).toBe(true);
      source.surface!.deleteBackward();
      expect(charts(packageOf(source))).toHaveLength(0);

      const target = mount(bytesOf(body(destination === 'body' ? '' : TEXT_BOX)));
      expect(await savedDocumentXml(target)).not.toContain('xmlns:cx1=');
      if (destination === 'body') caretAtEnd(target);
      else selectFirstDrawing(target);
      expect(target.surface!.pasteRich(text, html)).toBe(true);
      expect(charts(packageOf(target))).toHaveLength(1);
      expect(charts(await saved(target))).toHaveLength(1);
      const xml = await savedDocumentXml(target);
      expect(xml).toContain('http://schemas.microsoft.com/office/drawing/2015/9/8/chartex');
      expect(xml).toContain('Requires=');
      expect(xml).toContain('Before');
      expect(xml).toContain('After');
    });
  }

  test('a chart keeps its choice when the target uses its prefix for another namespace', async () => {
    const { text, html } = copyAll(mount(chartDocument('chartex with a fallback')));
    const files = unzipSync(bytesOf(body('')));
    const main = 'word/document.xml';
    files[main] = strToU8(
      strFromU8(files[main]!).replace('<w:document ', '<w:document xmlns:cx1="urn:target" ')
    );
    const target = mount(zipSync(files));
    caretAtEnd(target);
    expect(target.surface!.pasteRich(text, html)).toBe(true);
    const xml = await savedDocumentXml(target);
    const prefix = xml.match(/Requires="([^"]+)"/)?.[1];
    expect(prefix).toBeDefined();
    expect(xml).toContain(
      `xmlns:${prefix}="http://schemas.microsoft.com/office/drawing/2015/9/8/chartex"`
    );
    expect(charts(await saved(target))).toHaveLength(1);
  });

  test('a failed chart paste never retries the selection as HTML or plain text', async () => {
    const { text, html } = copyAll(mount(chartDocument('chartex with a fallback')));
    const target = mount(bytesOf(body('')));
    selectAll(target);
    const before = await savedDocumentXml(target);
    const surface = target.surface!;
    const selection = surface.state().selection;
    const paste = spyOn(surface.session, 'applyFragmentPaste').mockReturnValueOnce({
      ok: false,
      reason: 'invalidArgs',
      detail: 'invalid-qname',
    });
    try {
      expect(surface.pasteRich(text, html)).toBe(false);
      expect(paste).toHaveBeenCalledTimes(1);
      expect(surface.state().lastRejection).toBe(DRAWING_PASTE_FAILED_REASON);
      expect(surface.state().selection).toEqual(selection);
      expect(await savedDocumentXml(target)).toBe(before);
    } finally {
      paste.mockRestore();
    }
  });

  for (const shape of SHAPES) {
    test(`a cut table with a chart cannot replace selected box text: ${shape}`, async () => {
      const files = unzipSync(chartDocument(shape));
      const main = 'word/document.xml';
      const xml = strFromU8(files[main]!);
      files[main] = strToU8(
        xml
          .replace(
            '<w:body>',
            '<w:body><w:tbl><w:tblGrid><w:gridCol w:w="8400"/></w:tblGrid><w:tr><w:tc>'
          )
          .replace('</w:body>', '</w:tc></w:tr></w:tbl><w:p/></w:body>')
      );
      const source = mount(zipSync(files));
      const { text, html } = copyAll(source);
      expect(text).toContain('Before');
      source.surface!.deleteBackward();
      expect(charts(packageOf(source))).toHaveLength(0);

      const target = mount(bytesOf(body(TEXT_BOX)));
      const box = selectFirstDrawing(target);
      const before = await savedDocumentXml(target);
      const selection = target.surface!.state().selection;
      expect(target.surface!.pasteRich(text, html)).toBe(false);
      expect(target.surface!.state().lastRejection).toBe(TEXT_BOX_PICTURE_PASTE_REASON);
      expect(target.snapshot().image?.id).toBe(box);
      expect(target.surface!.state().selection).toEqual(selection);
      expect(await savedDocumentXml(target)).toBe(before);
    });

    test(`copies the chart and the text into another document: ${shape}`, async () => {
      const source = mount(chartDocument(shape));
      const { text, html } = copyAll(source);
      expect(text).toContain('Before');
      const target = mount(chartDocument(shape));
      selectAll(target);
      expect(target.exec({ type: 'paste', text, html })).toMatchObject({ ok: true, changed: true });
      expect(texts(target).filter(Boolean)).toEqual(texts(source));

      const original = charts(packageOf(source));
      for (const pkg of [packageOf(target), await saved(target)]) {
        const pasted = charts(pkg);
        expect(pasted).toHaveLength(original.length);
        for (const [index, chart] of pasted.entries()) {
          expect(chart.root.localName).toBe('chartSpace');
          expect(chart.reaches).toHaveLength(original[index]!.reaches.length);
          expect(
            chart.reaches.every((part) => part && (pkg.parts.has(part) || pkg.partBytes.has(part)))
          ).toBe(true);
          const book = chart.reaches.find((part) => part!.endsWith('.xlsx'));
          if (shape === 'classic') expect(binaryPartBytes(pkg, book!)).toEqual(WORKBOOK);
        }
      }
    });

    test(`cut and paste moves the chart, and undo restores it: ${shape}`, () => {
      const editor = mount(chartDocument(shape));
      const before = texts(editor);
      const { text, html } = copyAll(editor);
      editor.surface!.deleteBackward();
      expect(texts(editor)).toEqual(['']);
      expect(charts(packageOf(editor))).toHaveLength(0);
      expect(editor.surface!.pasteRich(text, html)).toBe(true);
      expect(texts(editor).filter(Boolean)).toEqual(before);
      expect(charts(packageOf(editor)).length).toBeGreaterThan(0);
      editor.exec({ type: 'undo' });
      expect(charts(packageOf(editor))).toHaveLength(0);
      editor.exec({ type: 'undo' });
      expect(texts(editor)).toEqual(before);
    });
  }

  test('each paste gives the chart parts of its own', () => {
    const editor = mount(chartDocument('classic'));
    const { text, html } = copyAll(editor);
    for (let count = 0; count < 2; count += 1) {
      caretAtEnd(editor);
      expect(editor.surface!.pasteRich(text, html)).toBe(true);
    }
    const all = charts(packageOf(editor)).flatMap(({ part, reaches }) => [part, ...reaches]);
    expect(all).toHaveLength(12);
    expect(new Set(all).size).toBe(12);
  });

  test('a selection inside the chart paragraph copies the chart', () => {
    const editor = mount(chartDocument('classic'));
    const paragraphId = editor.surface!.session.paragraphIds()[1]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 0 },
      head: { paragraphId, offset: 2 },
    });
    const { text, html } = editor.surface!.copyFlavours();
    caretAtEnd(editor);
    expect(editor.surface!.pasteRich(text, html)).toBe(true);
    expect(charts(packageOf(editor))).toHaveLength(2);
  });

  test('a selected chartex chart copies by itself', () => {
    const editor = mount(chartDocument('chartex'));
    const surface = editor.surface!;
    const paragraphId = surface.session.paragraphIds()[1]!;
    let drawingNodeId = '';
    const walk = (node: OoxmlNode): void => {
      if (node.kind === 'textValue') return;
      if (node.kind === 'drawing') drawingNodeId = node.id;
      node.children.forEach(walk);
    };
    walk(surface.session.part().root);
    expect(surface.selectDrawing(drawingNodeId, paragraphId)).toBe(true);
    const { text, html, reason } = surface.copyFlavours();
    expect(reason).toBeUndefined();
    caretAtEnd(editor);
    expect(surface.pasteRich(text, html)).toBe(true);
    const all = charts(packageOf(editor));
    expect(new Set(all.map(({ part }) => part)).size).toBe(2);
  });

  test('a suggested paste proposes the chart with the text', () => {
    const editor = mount(chartDocument('classic'));
    const { text, html } = copyAll(editor);
    expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    caretAtEnd(editor);
    expect(editor.surface!.pasteRich(text, html)).toBe(true);
    expect(charts(packageOf(editor))).toHaveLength(2);
    expect(editor.exec({ type: 'rejectAllRevisions' }).ok).toBe(true);
    expect(charts(packageOf(editor))).toHaveLength(1);
  });

  for (const kind of ['moveFrom', 'moveTo'] as const) {
    test(`a chart beside ${kind} cannot fall back to a text-only suggestion`, async () => {
      const files = unzipSync(chartDocument('classic'));
      const main = 'word/document.xml';
      const moved = `<w:${kind} w:id="6" w:author="Reviewer"><w:r><w:t>Moved</w:t></w:r></w:${kind}>`;
      files[main] = strToU8(strFromU8(files[main]!).replace('<w:p>', '<w:p>' + moved));
      const source = mount(zipSync(files));
      const { text, html } = copyAll(source);
      source.surface!.deleteBackward();
      expect(charts(packageOf(source))).toHaveLength(0);
      const target = mount(chartDocument('classic'));
      expect(target.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      caretAtEnd(target);
      const before = packageOf(target);
      const selection = target.surface!.state().selection;
      const result = target.exec({ type: 'paste', text, html });
      expect(result.ok).toBe(false);
      expect(shownClipboardRefusal(target.snapshot().lastRejection)).toBe(
        'this selection cannot be pasted as a tracked change'
      );
      expect(packageOf(target)).toBe(before);
      expect(target.surface!.state().selection).toEqual(selection);
      expect(target.snapshot().editingMode).toBe('suggesting');
      expect(charts(await saved(target))).toHaveLength(1);
      expect(target.exec({ type: 'setEditingMode', mode: 'editing' }).ok).toBe(true);
      expect(target.exec({ type: 'paste', text, html }).ok).toBe(true);
      expect(charts(await saved(target))).toHaveLength(2);
    });
  }

  for (const targetKind of ['selected row', 'cell caret', 'selected cells'] as const) {
    test(`a tracked move and chart stay together when pasted into the table (${targetKind})`, async () => {
      const files = unzipSync(chartDocument('classic'));
      const main = 'word/document.xml';
      const contents = strFromU8(files[main]!).split('<w:body>')[1]!.split('</w:body>')[0]!;
      const move = '<w:moveTo w:id="5" w:author="Reviewer"><w:r><w:t>Moved</w:t></w:r></w:moveTo>';
      function table(inner: string) {
        const cell = '<w:tc><w:tcPr><w:tcW w:w="4200" w:type="dxa"/></w:tcPr>';
        const row = '<w:tr>' + cell + inner + '</w:tc>' + cell + '<w:p/></w:tc></w:tr>';
        const body =
          '<w:tbl><w:tblGrid><w:gridCol w:w="4200"/><w:gridCol w:w="4200"/></w:tblGrid>' +
          row +
          '</w:tbl><w:p/>';
        const xml = strFromU8(files[main]!).replace(contents, body);
        return mount(zipSync({ ...files, [main]: strToU8(xml) }));
      }
      const source = table(contents.replace('<w:p>', '<w:p>' + move));
      const target = table('<w:p><w:r><w:t>Target</w:t></w:r></w:p>');
      const at = { row: 0, column: 0 },
        last = { row: 0, column: 1 };
      selectCellRectangle(source.surface!, at, last, { asRows: true });
      const { text, html } = source.surface!.copyFlavours();
      expect(fragmentFromHtml(html!)?.rows).toBe('rows');
      expect(target.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      const select = () => {
        if (targetKind === 'cell caret') {
          const pos = { paragraphId: target.surface!.session.paragraphIds()[0]!, offset: 1 };
          target.surface!.setSelection({ anchor: pos, head: pos });
        } else
          selectCellRectangle(target.surface!, at, last, { asRows: targetKind === 'selected row' });
      };
      select();
      const before = packageOf(target);
      const cells = target.surface!.state().cellSelection;
      expect(target.surface!.pasteRich(text, html)).toBe(false);
      expect(target.snapshot().lastRejection).toBe(
        'this selection cannot be pasted as a tracked change'
      );
      expect(packageOf(target)).toBe(before);
      expect(target.surface!.state().cellSelection).toEqual(cells);
      expect(target.exec({ type: 'setEditingMode', mode: 'editing' }).ok).toBe(true);
      select();
      expect(target.surface!.pasteRich(text, html)).toBe(true);
      expect(charts(await saved(target))).toHaveLength(1);
      const xml = strFromU8(unzipSync(new Uint8Array(await target.save()))[main]!);
      expect(xml).toContain('<w:moveTo ');
    });
  }

  test('the sample document copies with both charts', async () => {
    const bytes = readFileSync(
      new URL('../../../../../examples/vite/public/sample.docx', import.meta.url)
    );
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: new Uint8Array(bytes),
    });
    editors.push(editor);
    while (!editor.surface) await new Promise((resolve) => setTimeout(resolve, 10));
    const fragment = fragmentFromHtml(copyAll(editor).html)!;
    const read = readOoxmlPackage(fragment.bytes);
    if (!read.ok) throw new Error(read.reason);
    expect(charts(read.package)).toHaveLength(2);
    expect(charts(read.package).map(({ reaches }) => reaches)).toEqual([
      ['/word/embeddings/combo.xlsx'],
      ['/word/embeddings/doughnut.xlsx'],
    ]);
  }, 60_000);
});
