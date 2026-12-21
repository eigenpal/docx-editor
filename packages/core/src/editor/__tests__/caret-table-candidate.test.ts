// A w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) sits in a table only when a w:tc (CT_Tc,
// §17.4.65) holds it: directly, through a block w:sdt (CT_SdtBlock, §17.5.2.29), through a
// nested w:tbl (CT_Tbl, §17.4.37), or through the wp:txbxContent (CT_TxbxContent,
// §20.4.2.38) of a text box. The table chrome must not walk every page of the layout to
// learn that a caret in body text is outside every table.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import { paragraphMaybeInTableCell } from '../caret-table-candidate.ts';
import { tableContextAt } from '../../layout/semantic-cell-selection.ts';
import { paragraphTextOf } from '../../store/store/paragraph-model-text.ts';
import { cachedUniqueNode } from '../../store/package/ooxml-edit.ts';
import { readOoxmlPackage } from '../../store/package/ooxml-package.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../../store/package/ooxml-tree.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (content: string, tcPr = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/>${tcPr}</w:tcPr>${content}</w:tc>`;
const tbl = (rows: string) =>
  '<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr>' +
  `<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>${rows}</w:tbl>`;
const tr = (cells: string) => `<w:tr>${cells}</w:tr>`;

/** An inline text box that holds `content`, in a paragraph that also reads `host`. */
const textBox = (content: string, host: string) =>
  '<w:p><w:r><w:drawing><wp:inline><wp:extent cx="2000000" cy="900000"/>' +
  '<wp:docPr id="1" name="Box"/>' +
  `<a:graphic><a:graphicData uri="${WPS}"><wps:wsp><wps:spPr><a:xfrm><a:off x="0" y="0"/>` +
  '<a:ext cx="2000000" cy="900000"/></a:xfrm><a:prstGeom prst="rect"/></wps:spPr>' +
  `<wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp>` +
  `</a:graphicData></a:graphic></wp:inline></w:drawing></w:r><w:r><w:t>${host}</w:t></w:r></w:p>`;

const BODY_PARAGRAPHS = 240;
const BODY =
  p('lead') +
  tbl(
    // A vertical merge (w:vMerge, CT_VMerge, §17.4.84) spans the first column of two rows.
    tr(
      tc(p('merged'), '<w:vMerge w:val="restart"/>') + tc(tbl(tr(tc(p('nested')) + tc(p('n2')))))
    ) +
      tr(
        tc('<w:p/>', '<w:vMerge/>') +
          tc(`<w:sdt><w:sdtContent>${p('control')}</w:sdtContent></w:sdt>`)
      ) +
      tr(tc(p('plain cell')) + tc(textBox(p('box in cell'), 'cell host')))
  ) +
  textBox(tbl(tr(tc(p('box table')) + tc(p('b2')))), 'body host') +
  Array.from({ length: BODY_PARAGRAPHS }, (_, i) => p(`body ${i}`)).join('');

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:wps="${WPS}" xmlns:wp="${WP}" xmlns:a="${A}">` +
        `<w:body>${body}</w:body></w:document>`
    ),
  });
}

/** Every w:p of the part, the text box stories included. */
function paragraphsOf(part: OoxmlPart): OoxmlElement[] {
  const found: OoxmlElement[] = [];
  const visit = (node: OoxmlNode) => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'paragraph') found.push(node);
    if ('children' in node) for (const child of node.children) visit(child);
  };
  visit(part.root);
  return found;
}

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const container of mounted.splice(0)) container.remove();
});

function mount() {
  const container = document.createElement('div');
  document.body.append(container);
  mounted.push(container);
  const result = mountPaginatedSurface(container, docx(BODY), { scale: 1, author: 'Reader' });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  const surface = result.surface;
  const idOf = (text: string) => {
    const part = surface.session.part();
    // A text box host also reads its drawing's object replacement character.
    const found = paragraphsOf(part).find(
      (node) => paragraphTextOf(part, node.id)?.replaceAll('\uFFFC', '') === text
    );
    if (!found) throw new Error(`no paragraph reads ${text}`);
    return found.id;
  };
  const caretIn = (text: string) => {
    const paragraphId = idOf(text);
    surface.setSelection({ anchor: { paragraphId, offset: 0 }, head: { paragraphId, offset: 0 } });
  };
  const grip = () => container.querySelector<HTMLButtonElement>('.docx-table-row-handle');
  return { surface, idOf, caretIn, grip };
}

/** Count reads of the layout's page slots by the table caret context, until `stop()`. */
function countTableCaretPageReads(pages: readonly unknown[]) {
  let reads = 0;
  const descriptors = pages.map((_, i) => Object.getOwnPropertyDescriptor(pages, i)!);
  descriptors.forEach((descriptor, i) =>
    Object.defineProperty(pages, i, {
      configurable: true,
      enumerable: descriptor.enumerable,
      get() {
        if (new Error().stack?.includes('table-caret-context')) reads += 1;
        return descriptor.value;
      },
    })
  );
  return {
    reads: () => reads,
    stop: () => descriptors.forEach((d, i) => Object.defineProperty(pages, i, d)),
  };
}

describe('paragraphMaybeInTableCell', () => {
  test('never answers false for a paragraph that the layout places in a table', () => {
    const { surface, idOf } = mount();
    const part = surface.session.part();
    const layout = surface.layout();
    const ids = paragraphsOf(part).map((node) => node.id);
    expect(ids.length).toBeGreaterThan(BODY_PARAGRAPHS);
    for (const id of ids)
      if (tableContextAt(layout, id)) expect(paragraphMaybeInTableCell(part, id)).toBe(true);
    for (const text of ['merged', 'nested', 'control', 'plain cell', 'box table']) {
      expect(tableContextAt(layout, idOf(text))).not.toBeNull();
      expect(paragraphMaybeInTableCell(part, idOf(text))).toBe(true);
    }
    // A text box in a cell starts a story of its own, outside the table. Keep the doubt.
    expect(paragraphMaybeInTableCell(part, idOf('box in cell'))).toBe(true);
    for (const text of ['lead', 'body host', 'body 0', `body ${BODY_PARAGRAPHS - 1}`])
      expect(paragraphMaybeInTableCell(part, idOf(text))).toBe(false);
  });

  test('keeps the doubt for another part and for a part without a node index', () => {
    const { surface, idOf } = mount();
    const part = surface.session.part();
    expect(paragraphMaybeInTableCell(part, '/word/header1.xml#0')).toBe(true);
    const read = readOoxmlPackage(docx(BODY));
    if (!read.ok) throw new Error(read.reason);
    const fresh = read.package.parts.get('/word/document.xml')!;
    const id = idOf('body 0');
    expect(cachedUniqueNode(fresh.root, id)).toBeUndefined();
    expect(paragraphMaybeInTableCell(fresh, id)).toBe(true);
    // The read did not build the index: that is a walk over the whole part.
    expect(cachedUniqueNode(fresh.root, id)).toBeUndefined();
  });
});

describe('the table chrome with a caret in body text', () => {
  test('reads no page for the table context, and still follows a caret into a cell', () => {
    const { surface, caretIn, grip } = mount();
    const layout = surface.layout();
    expect(layout.pages.length).toBeGreaterThan(4);
    const counter = countTableCaretPageReads(layout.pages);
    try {
      // Each body paragraph is a new question for the layout's table caret context.
      for (const index of [0, 37, 80, 121, 160, 199, BODY_PARAGRAPHS - 1]) {
        caretIn(`body ${index}`);
        expect(grip()).toBeNull();
      }
      caretIn('body host');
      expect(grip()).toBeNull();
      expect(counter.reads()).toBe(0);
      expect(surface.layout()).toBe(layout);
      // The merged cell, a nested table and a block control keep their row grip.
      for (const text of ['merged', 'nested', 'control', 'plain cell']) {
        caretIn(text);
        expect(grip()).not.toBeNull();
      }
      // A real cell lookup detects a stale stack filter after a file rename.
      expect(counter.reads()).toBeGreaterThan(0);
    } finally {
      counter.stop();
    }
  });
});
