// Backspace at a table cell edge (ECMA-376 Part 1, 17.4.65 tc) does nothing: at the start
// of a cell, and at the start of the paragraph right after a table, the caret stays where it
// is, no paragraph joins, and no refusal is reported. Inside a cell, Backspace still joins.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { paragraphTextOf } from '../../store/store/tree-ops.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const HDR = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header';

function docx(body: string, header?: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdH" Type="${HDR}" Target="header1.xml"/></Relationships>`
    ),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${header ?? p('Head')}</w:hdr>`),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}` +
        (header ? '<w:sectPr><w:headerReference w:type="default" r:id="rIdH"/></w:sectPr>' : '') +
        '</w:body></w:document>'
    ),
  });
}

const p = (text: string) => (text ? `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>` : '<w:p/>');
const tc = (content: string) => `<w:tc>${content}</w:tc>`;
const table = (rows: string[][]) =>
  `<w:tbl>${rows.map((row) => `<w:tr>${row.map(tc).join('')}</w:tr>`).join('')}</w:tbl>`;
const NESTED = table([
  [p('N1'), p('N2')],
  [p('N3'), p('N4')],
]);
const BODY =
  p('Before') +
  table([
    [p('A1'), p('B1') + p('B1b')],
    [p('A2'), p('')],
  ]) +
  p('After') +
  table([[p('C1'), p('D1')]]) +
  p('') +
  p('Tail') +
  table([[p('Outer') + NESTED + p('Post'), p('E1')]]) +
  p('End');

function mount(options: { author?: string } = {}): PaginatedSurface {
  const container = document.createElement('div');
  const result = mountPaginatedSurface(container, docx(BODY), { scale: 1, ...options });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  return result.surface;
}

function texts(surface: PaginatedSurface): string[] {
  return surface.session.paragraphIds().map((id) => paragraphTextOf(surface.session.part(), id));
}

/** The id of the `nth` paragraph (0-based) whose text is `text`. */
function idOf(surface: PaginatedSurface, text: string, nth = 0): string {
  const ids = surface.session
    .paragraphIds()
    .filter((id) => paragraphTextOf(surface.session.part(), id) === text);
  const id = ids[nth];
  if (!id) throw new Error(`no paragraph ${nth} with text "${text}"`);
  return id;
}

function caretAt(surface: PaginatedSurface, paragraphId: string, offset: number): void {
  surface.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
}

/** Backspace at `paragraphId` offset 0 changes nothing: text, caret, history, and refusal. */
function expectNoOp(surface: PaginatedSurface, paragraphId: string): void {
  const before = texts(surface);
  const revision = surface.state().revision;
  caretAt(surface, paragraphId, 0);
  surface.deleteBackward();
  expect(texts(surface)).toEqual(before);
  expect(surface.state().selection.head).toEqual({ paragraphId, offset: 0 });
  expect(surface.state().selection.anchor).toEqual({ paragraphId, offset: 0 });
  expect(surface.state().revision).toBe(revision);
  expect(surface.state().lastRejection).toBeNull();
}

describe('Backspace at a table cell edge', () => {
  test('at the start of the first cell, after a paragraph', () => {
    const surface = mount();
    expectNoOp(surface, idOf(surface, 'A1'));
  });

  test('at the start of a cell in the middle of a row and at the start of a row', () => {
    const surface = mount();
    expectNoOp(surface, idOf(surface, 'B1'));
    expectNoOp(surface, idOf(surface, 'A2'));
  });

  test('at the start of an empty cell', () => {
    const surface = mount();
    expectNoOp(surface, idOf(surface, '', 0));
  });

  test('at the start of the paragraph after a table', () => {
    const surface = mount();
    expectNoOp(surface, idOf(surface, 'After'));
  });

  test('at the start of an empty paragraph after a table: the paragraph stays', () => {
    const surface = mount();
    // Empty paragraphs in order: cell B2, then the one after the C1/D1 table.
    expectNoOp(surface, idOf(surface, '', 1));
  });

  test('in a nested table cell, and in the outer cell paragraph after the nested table', () => {
    const surface = mount();
    expectNoOp(surface, idOf(surface, 'N3'));
    expectNoOp(surface, idOf(surface, 'N1'));
    expectNoOp(surface, idOf(surface, 'Post'));
  });

  test('in suggesting mode: no change and no revision', () => {
    const surface = mount({ author: 'Reviewer' });
    surface.setEditingMode('suggest');
    expectNoOp(surface, idOf(surface, 'A2'));
    expectNoOp(surface, idOf(surface, 'After'));
  });

  test('in a header table: no change, and the header text is unchanged', () => {
    const container = document.createElement('div');
    const header =
      p('Head') +
      table([
        [p('H1'), p('H2')],
        [p('H3'), p('H4')],
      ]) +
      p('HeadEnd');
    const result = mountPaginatedSurface(container, docx(p('Body'), header), { scale: 1 });
    if (!result.ok) throw new Error(result.reason);
    const surface = result.surface;
    expect(surface.enterHeaderFooter({ rId: 'rIdH' })).toBe(true);
    const scope = { kind: 'headerFooter', rId: 'rIdH' } as const;
    const ids = surface.session.paragraphIdsIn(scope);
    const textIn = (id: string) => paragraphTextOf(surface.session.partFor(scope)!, id);
    const before = ids.map(textIn);
    for (const text of ['H3', 'H2', 'HeadEnd']) {
      const id = ids.find((candidate) => textIn(candidate) === text)!;
      caretAt(surface, id, 0);
      surface.deleteBackward();
      expect(surface.state().selection.head).toEqual({ paragraphId: id, offset: 0 });
      expect(surface.state().lastRejection).toBeNull();
    }
    expect(surface.session.paragraphIdsIn(scope).map(textIn)).toEqual(before);
  });

  test('control: a second paragraph in a cell still joins into the first', () => {
    const surface = mount();
    const b1 = idOf(surface, 'B1');
    caretAt(surface, idOf(surface, 'B1b'), 0);
    surface.deleteBackward();
    expect(paragraphTextOf(surface.session.part(), b1)).toBe('B1B1b');
    expect(surface.state().selection.head).toEqual({ paragraphId: b1, offset: 2 });
  });

  test('control: the first paragraph in the outer cell does not join the paragraph before', () => {
    const surface = mount();
    expectNoOp(surface, idOf(surface, 'Outer'));
  });
});
