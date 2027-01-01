import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { decodePort, PNG_1X1 } from './image-decode-harness.ts';
import {
  chunk,
  importPackage,
  pathParagraph,
} from '../../layout/__tests__/document-import-fixtures.ts';
import { guideParagraph, phoneticGuide } from '../../layout/__tests__/ruby-fixture.ts';
import { addingSettings } from './saved-page-view-fixture.ts';
import { openDocumentForExport } from '../../export/export-session.ts';
import { linesOf, type SemanticLayout } from '../../layout/semantic-records.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { EMPTY_NUMBERING_INDEX } from '../../layout/numbering-index.ts';
import { refreshSurfaceRefFieldResults } from '../surface-ref-field-refresh.ts';
import { serializeOoxmlPart } from '../../store/index.ts';
import { docx } from './replace-all-matches-fixture.ts';
import { docx as tocDocx, HEADING } from './toc-refresh-fixtures.ts';
import { FOOTER_R_ID, HEADER_R_ID, storyParityDocx } from './story-parity-fixture.ts';

const paragraph = (text: string) => '<w:p><w:r><w:t>' + text + '</w:t></w:r></w:p>';
const boundary = '<w:doNotDisplayPageBoundaries/>';
const pages =
  paragraph('North') + '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' + paragraph('South');
const virtual = (scale = '150%', actual = 'false', width = '540') =>
  '<w:readModeInkLockDown w:w="' +
  width +
  '" w:h="690" w:actualPg="' +
  actual +
  '" w:fontSz="' +
  scale +
  '"/>';

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function open(bytes: Uint8Array) {
  const container = document.createElement('div');
  const editor = createDocxEditor({
    container,
    document: bytes,
    fonts: [],
    imageDecodePort: decodePort(),
  });
  editors.push(editor);
  const surface = editor.surface!;
  const layout = () => surface.layout();
  return { editor, surface, container, layout, first: () => layout().pages[0]! };
}

async function printed(bytes: Uint8Array) {
  const result = openDocumentForExport(bytes);
  if (!result.ok) throw new Error(result.reason);
  try {
    return await result.session.layout();
  } finally {
    result.session.dispose();
  }
}

function allStories(settings: string) {
  return addingSettings(storyParityDocx(), settings);
}

function size(layout: SemanticLayout, text: string) {
  return linesOf(layout)
    .flatMap((line) => line.spans)
    .find((span) => span.text === text)!.style.fontSizePt;
}

// w:altChunk (CT_AltChunk, §17.17.2.1) with either w:matchSrc (CT_OnOff, §17.17.2.3)
// choice uses w:readModeInkLockDown (CT_ReadingModeInkLockDown, §17.15.1.66) on screen.
test('reading pages scale imported styles once and keep the original size limit for print', async () => {
  const body = paragraph('North') + chunk() + chunk('<w:matchSrc/>') + paragraph('South');
  const source = pathParagraph.replace('Cross the bridge.', 'Hill');
  const large = source.replace('<w:r>', '<w:r><w:rPr><w:sz w:val="80"/></w:rPr>');
  const bytes = importPackage(body, { data: importPackage(source + large) });
  const sizes = (layout: SemanticLayout) =>
    linesOf(layout)
      .flatMap((line) => line.spans)
      .filter((span) => span.unsupported?.preview)
      .map((span) => span.style.fontSizePt);
  const original = [12, 40, 12, 40];
  expect(sizes(await printed(bytes))).toEqual(original);
  for (const scale of [0.75, 2]) {
    const { editor, layout } = open(addingSettings(bytes, virtual(String(100 * scale) + '%')));
    expect(sizes(layout())).toEqual(original.map((pt) => pt * scale));
    const saved = new Uint8Array(await editor.save());
    expect(sizes(await printed(saved))).toEqual(original);
    expect(sizes(open(saved).layout())).toEqual(sizes(layout()));
  }
});

test('reading pages scale both levels of phonetic guides and keep their printed distance', async () => {
  const explicit = guideParagraph(
    phoneticGuide({
      base: '<w:r><w:t>wil</w:t></w:r><w:r><w:rPr><w:sz w:val="20"/></w:rPr><w:t>low</w:t></w:r>',
      guide: '<w:r><w:rPr><w:sz w:val="40"/></w:rPr><w:t>WIL-oh</w:t></w:r>',
    })
  );
  const fallback = guideParagraph(
    phoneticGuide().replace(/<w:(?:hps|hpsRaise|hpsBaseText) [^>]+\/>/g, '')
  );
  const direct = guideParagraph(
    phoneticGuide({
      guide: '<w:r><w:rPr><w:sz w:val="14"/></w:rPr><w:t>WIL-oh</w:t></w:r>',
    }).replace('<w:hps w:val="12"/>', '')
  );
  function check(layout: SemanticLayout, scale: number) {
    const groups = linesOf(layout)
      .flatMap((line) => line.spans)
      .filter((span) => span.ruby);
    expect(groups).toHaveLength(3);
    for (const [index, span] of groups.entries()) {
      const { runs, geometry } = span.ruby!;
      const base = runs.filter((r) => r.level === 'base');
      const guide = runs.find((r) => r.level === 'guide')!;
      expect(base.map((r) => r.style.fontSizePt)).toEqual(
        index ? [12 * scale] : [12 * scale, 10 * scale]
      );
      expect(guide.style.fontSizePt).toBe((index === 2 ? 7 : 6) * scale);
      expect(geometry.baseline - guide.box.y - guide.baseline).toBeCloseTo(12 * scale);
    }
  }
  for (const scale of [2, 0.75]) {
    const input = docx(explicit + fallback + direct, virtual(String(100 * scale) + '%'));
    const { editor, layout } = open(input);
    check(layout(), scale);
    check(await printed(new Uint8Array(await editor.save())), 1);
  }
});

test('the reading page changes both script sizes without changing the toolbar or the printed section', async () => {
  const body =
    '<w:p><w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:t>Start</w:t></w:r>' +
    '<w:r><w:rPr><w:szCs w:val="32"/><w:cs/></w:rPr><w:t>End</w:t></w:r></w:p>' +
    paragraph('Default');
  const bytes = docx(body, '<w:view w:val="web"/>' + virtual() + boundary);
  const { editor, surface, first, layout } = open(bytes);
  expect(first().box).toMatchObject({ width: 405, height: 517.5 });
  expect(editor.getPageGeometry()[0]?.box).toMatchObject({ width: 540, height: 690 });
  expect(size(layout(), 'Start')).toBe(18);
  expect(size(layout(), 'End')).toBe(24);
  expect(size(layout(), 'Default')).toBe(18);
  const at = { paragraphId: surface.session.paragraphIds()[0]!, offset: 2 };
  surface.setSelection({ anchor: at, head: at });
  expect(editor.snapshot().formatting?.fontSizePt).toBe(12);
  surface.type('a');
  expect(surface.session.bodyText()).toContain('Staart');
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  const saved = new Uint8Array(await editor.save());
  expect(strFromU8(unzipSync(saved)['word/document.xml']!)).toContain('w:sz w:val="24"');
  expect(open(saved).first().box).toEqual(first().box);
  const print = await printed(saved);
  expect(print.pages[0]!.box).toMatchObject({ width: 612, height: 792 });
  expect(size(print, 'End')).toBe(16);
});

test('each section and a replacement document read their own settings', () => {
  const body =
    '<w:p><w:pPr><w:sectPr><w:pgSz w:w="12000" w:h="16000"/></w:sectPr></w:pPr>' +
    '<w:r><w:t>East</w:t></w:r></w:p>' +
    paragraph('West') +
    '<w:sectPr/>';
  const { editor, layout } = open(docx(body, virtual('85', 'off')));
  expect(layout().pages.map((page) => page.box.width)).toEqual([405, 405]);
  expect(size(layout(), 'West')).toBe(10.2);
  editor.load(docx(body, virtual('125.5%', '0')));
  expect(size(layoutOf(editor), 'West')).toBeCloseTo(15.06);
  editor.load(docx(body, virtual('200%', 'true')));
  expect(layoutOf(editor).pages.map((page) => page.box.width)).toEqual([600, 612]);
  expect(size(layoutOf(editor), 'West')).toBe(12);
});

const layoutOf = (editor: DocxEditorInstance) => editor.surface!.layout();

test('invalid sizing cannot override the normal section or multiply the run size', () => {
  for (const settings of [
    virtual('0%'),
    virtual('Infinity'),
    virtual('150%', '0', '0'),
    virtual('150%', '0', '999999999'),
    virtual('150.5%%'),
    virtual('600%'),
    virtual('100', 'invalid'),
    virtual().replace(' w:actualPg="false"', ''),
  ]) {
    const { first, layout } = open(docx(pages, settings));
    expect(first().box).toMatchObject({ width: 612, height: 792 });
    expect(size(layout(), 'North')).toBe(12);
  }
});

test('collapsed print pages keep pagination and move the caret on the second sheet', async () => {
  const bytes = docx(pages, boundary);
  const { container, layout, surface, first, editor } = open(bytes);
  const [a, b] = layout().pages;
  expect(layout().pages).toHaveLength(2);
  expect(a!.box.height).toBeLessThan(72);
  expect(b!.box.y).toBe(a!.box.height);
  expect(b!.contentBox.y).toBe(b!.box.y);
  expect(container.querySelectorAll('[data-docx-hf]').length).toBe(0);
  const at = { paragraphId: surface.session.paragraphIds().at(-1)!, offset: 2 };
  surface.setSelection({ anchor: at, head: at });
  surface.type('u');
  expect(surface.session.bodyText()).toContain('Souuth');
  expect(layout().pages[1]!.box.y).toBe(first().box.height);
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(surface.session.bodyText()).toContain('South');
  const print = await printed(new Uint8Array(await editor.save()));
  expect(print.pages).toHaveLength(2);
  expect(print.pages[1]!.box.y).toBeGreaterThan(792);
});

test('show running stories for editing and restore compact pages with notes on exit', async () => {
  const bytes = allStories('<w:view w:val="print"/>' + boundary);
  const { first, surface, editor, layout } = open(bytes);
  const baseline = await printed(bytes);
  expect(first().header).toBeUndefined();
  expect(first().footer).toBeUndefined();
  expect(first().footnotes?.notes[0]?.box.y).toBeCloseTo(
    baseline.pages[0]!.footnotes!.notes[0]!.box.y - baseline.pages[0]!.contentBox.y
  );
  expect(layout().contentControls?.length).toBeGreaterThan(0);
  for (const rId of [HEADER_R_ID, FOOTER_R_ID]) {
    expect(surface.enterHeaderFooter({ rId })).toBe(true);
    expect(first().header?.rId).toBe(HEADER_R_ID);
    expect(first().footer?.rId).toBe(FOOTER_R_ID);
    surface.type('X');
    surface.exitHeaderFooter();
    expect(first().header).toBeUndefined();
    expect(first().footer).toBeUndefined();
  }
  const saved = unzipSync(new Uint8Array(await editor.save()));
  for (const name of ['header1', 'footer1'])
    expect(strFromU8(saved['word/' + name + '.xml']!)).toContain('XAlpha');
});

test('the print boundary setting is local to print layout and observes explicit false', () => {
  for (const settings of [
    '<w:view w:val="outline"/>' + boundary,
    '<w:doNotDisplayPageBoundaries w:val="off"/>',
    virtual() + boundary,
  ]) {
    const { first } = open(allStories(settings));
    expect(first().header?.rId).toBe(HEADER_R_ID);
    expect(first().contentBox.y).toBeGreaterThan(0);
  }
});

test('a virtual page break cannot change a saved PAGEREF result', async () => {
  const body =
    '<w:p><w:fldSimple w:instr=" PAGEREF finish "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>' +
    paragraph('Line').repeat(16) +
    '<w:p><w:bookmarkStart w:name="finish" w:id="1"/><w:r><w:t>End</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>';
  const input = docx(body, virtual('200%'));
  const { layout, editor, surface } = open(input);
  expect(layout().pages.length).toBeGreaterThan(1);
  const print = await printed(input);
  let pageReads = 0;
  const refresh = (target: typeof surface) =>
    refreshSurfaceRefFieldResults({
      session: target.session,
      editingMode: 'edit',
      collaboration: undefined,
      needsPrintLayout: true,
      layout: target.layout(),
      canonicalUnfilteredLayout: () => {
        pageReads++;
        return print;
      },
      styleCascade: undefined,
      numberingIndex: EMPTY_NUMBERING_INDEX,
      displayMode: 'proposed',
    });
  expect(refresh(open(docx(paragraph('No field'), virtual())).surface)).toBe(true);
  expect(pageReads).toBe(0);
  expect(refresh(surface)).toBe(true);
  expect(pageReads).toBe(1);
  const saved = new Uint8Array(await editor.save());
  expect((await printed(saved)).pages.length).toBe(1);
  expect(strFromU8(unzipSync(saved)['word/document.xml']!)).toContain('<w:t>1</w:t>');
});

test('copying formatting on a virtual page writes the two authored font sizes', async () => {
  const source =
    '<w:p><w:r><w:rPr><w:sz w:val="27"/><w:szCs w:val="31"/></w:rPr><w:t>Start</w:t></w:r></w:p>';
  const { editor, surface, layout } = open(docx(source + paragraph('Target'), virtual('135%')));
  const [a, b] = surface.session.paragraphIds();
  const select = (paragraphId: string, offset: number) => {
    surface.setSelection({ anchor: { paragraphId, offset: 0 }, head: { paragraphId, offset } });
  };
  select(a!, 5);
  expect(editor.snapshot().formatting?.fontSizePt).toBe(13.5);
  expect(surface.formatPainter.press()).toBe(true);
  select(b!, 6);
  expect(surface.formatPainter.apply()).toBe('painted');
  expect(size(layout(), 'Target')).toBeCloseTo(13.5 * 1.35);
  const bytes = new Uint8Array(await editor.save());
  const xml = strFromU8(unzipSync(bytes)['word/document.xml']!);
  const target = xml.slice(xml.lastIndexOf('<w:r>'));
  expect(target).toContain('w:sz w:val="27"');
  expect(target).toContain('w:szCs w:val="31"');
  expect(size(await printed(bytes), 'Target')).toBe(13.5);
});

test('field updates write the page count for print layout even when reading pages wrap', async () => {
  const body =
    '<w:p><w:fldSimple w:instr=" DOCPROPERTY Pages "><w:r><w:t>stale</w:t></w:r></w:fldSimple></w:p>' +
    paragraph('Line').repeat(16);
  const { editor, layout } = open(docx(body, virtual('200%')));
  expect(layout().pages.length).toBeGreaterThan(1);
  expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
  const saved = new Uint8Array(await editor.save());
  expect((await printed(saved)).pages.length).toBe(1);
  expect(strFromU8(unzipSync(saved)['word/document.xml']!)).toContain('<w:t>1</w:t>');
});

test('the table of contents uses printed page numbers on insertion and refresh', async () => {
  const body = '<w:p/>' + paragraph('Line').repeat(12) + HEADING;
  const { editor, surface, layout } = open(addingSettings(tocDocx(body), virtual('200%')));
  const start = { paragraphId: surface.session.paragraphIds()[0]!, offset: 0 };
  surface.setSelection({ anchor: start, head: start });
  for (const command of [
    { type: 'insertToc' },
    { type: 'refreshToc', mode: 'entire' },
    { type: 'refreshToc', mode: 'pageNumbers' },
  ] as const) {
    expect(editor.exec(command).ok).toBe(true);
    expect(layout().pages.length).toBeGreaterThan(1);
    const result = (xml: string) => xml.split(' PAGEREF ')[1]?.match(/<w:t>(\d+)<\/w:t>/)?.[1];
    expect(result(serializeOoxmlPart(surface.session.part()))).toBe('1');
    const saved = new Uint8Array(await editor.save());
    expect((await printed(saved)).pages).toHaveLength(1);
    const xml = strFromU8(unzipSync(saved)['word/document.xml']!);
    expect(result(xml)).toBe('1');
    // w:docPartObj (CT_SdtDocPart, §17.5.2.13) keeps its w:docPartGallery
    // (CT_String, §17.5.2.11) and one w:docPartUnique (CT_OnOff, §17.5.2.14).
    expect(xml.match(/<w:docPartUnique\b/g)).toHaveLength(1);
    expect(xml.match(/<w:docPartGallery\b/g)).toHaveLength(1);
  }
});

// w:cols (CT_Columns, §17.6.4) defines two 224 pt columns on the printed page.
test.each(['picture', 'chart'] as const)(
  'a %s uses the printed column width on insertion',
  async (kind) => {
    const body = paragraph('Line') + '<w:sectPr><w:cols w:num="2" w:space="400"/></w:sectPr>';
    for (const width of ['1600', '540']) {
      const { editor, surface } = open(docx(body, virtual('150%', '0', width)));
      const at = { paragraphId: surface.session.paragraphIds()[0]!, offset: 0 };
      surface.setSelection({ anchor: at, head: at });
      const result =
        kind === 'chart'
          ? editor.exec({ type: 'insertChart', chartType: 'columnClustered' })
          : await editor.executeImageCommand({
              type: 'insertImage',
              data: PNG_1X1,
              mime: 'image/png',
              widthPoints: 300,
              heightPoints: 100,
            });
      expect(result.ok).toBe(true);
      const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
      expect(Number(xml.match(/<wp:extent\b[^>]*\bcx="(\d+)"/)?.[1])).toBe(224 * 12700);
    }
  }
);

test('changing picture wrap preserves the printed position on a virtual page', async () => {
  const positions = [];
  for (const settings of ['', virtual('200%')]) {
    const { editor, surface, layout } = open(docx(paragraph('Trail'), settings));
    const at = { paragraphId: surface.session.paragraphIds()[0]!, offset: 5 };
    surface.setSelection({ anchor: at, head: at });
    expect(
      (
        await editor.executeImageCommand({
          type: 'insertImage',
          data: PNG_1X1,
          mime: 'image/png',
          widthPoints: 40,
          heightPoints: 20,
        })
      ).ok
    ).toBe(true);
    const drawing = linesOf(layout()).flatMap((line) => line.drawings ?? [])[0]!;
    expect(surface.selectDrawing(drawing.drawingNodeId, at.paragraphId)).toBe(true);
    expect(editor.exec({ type: 'setImageWrapType', target: 'square' }).ok).toBe(true);
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
    const offsets = Array.from(xml.matchAll(/<wp:posOffset>(-?\d+)<\/wp:posOffset>/g), (m) =>
      Number(m[1])
    );
    expect(offsets).toHaveLength(2);
    expect(offsets[0]).toBeGreaterThan(0);
    positions.push(offsets);
  }
  expect(positions[1]).toEqual(positions[0]);
});
