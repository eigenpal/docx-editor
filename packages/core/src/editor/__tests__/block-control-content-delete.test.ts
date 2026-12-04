// Deleting the text of a block-level content control keeps the control (#2399).
//
// A range that starts and ends inside a block control (`sdt`, ECMA-376 Part 1 §17.5.2.29,
// `CT_SdtBlock`) edits its content (`sdtContent`, §17.5.2.34) and never removes the control.
// Backspace, Delete, and Cut keep the control's first paragraph, which its start guards, and
// remove whole paragraphs after it. Typing over the range joins the paragraphs inside the
// control. An `sdtLocked` control (`ST_Lock`, §17.18.49) allows all of this, because only its
// removal is locked.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { zipSync, strToU8, unzipSync, strFromU8 } from 'fflate';
import { contentControlsIn, serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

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
      `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`
    ),
  });
}

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const sdt = (inner: string, lock?: string) =>
  `<w:sdt><w:sdtPr><w:alias w:val="Box"/><w:id w:val="7"/>${lock ? `<w:lock w:val="${lock}"/>` : ''}` +
  `</w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
const table = (inner: string) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>${inner}</w:tc></w:tr></w:tbl>`;
/** "one" | control [ "S1" | "S2" ] | "two". */
const body = (lock?: string) => p('one') + sdt(p('S1') + p('S2'), lock) + p('two');

const surfaces: PaginatedSurface[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const surface of surfaces.splice(0)) surface.destroy();
  for (const container of containers.splice(0)) container.remove();
});

function mount(
  xml: string | Uint8Array,
  extra: { readonly editingMode?: 'suggest'; readonly author?: string } = {}
): PaginatedSurface {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const result = mountPaginatedSurface(container, typeof xml === 'string' ? docx(xml) : xml, {
    scale: 1,
    ...extra,
  });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  surfaces.push(result.surface);
  return result.surface;
}

/** Selects paragraph `a` at `ao` to paragraph `b` at `bo`, by index in the story order. */
function select(surface: PaginatedSurface, a: number, ao: number, b: number, bo: number) {
  const ids = surface.session.paragraphIds();
  surface.setSelection({
    anchor: { paragraphId: ids[a]!, offset: ao },
    head: { paragraphId: ids[b]!, offset: bo },
  });
}

/** The body as P(...) and SDT[...] tokens, for readable expectations. */
function shape(surface: PaginatedSurface): string {
  return serializeOoxmlPart(surface.session.part())
    .replace(/ w14:\w+="[^"]*"/g, '')
    .replace(/[\s\S]*<w:body>/, '')
    .replace(/<w:sectPr[\s\S]*/, '')
    .replace(/<w:sdtPr>[\s\S]*?<\/w:sdtPr>/g, '')
    .replace(/<w:tbl>[\s\S]*?<w:tc>/g, 'TC{')
    .replace(/<\/w:tc>[\s\S]*?<\/w:tbl>/g, '}')
    .replace(/<\/?w:r>|<w:rPr\/>/g, '')
    .replace(/<w:t[^>]*>([^<]*)<\/w:t>/g, '$1')
    .replace(/<w:p>/g, 'P(')
    .replace(/<\/w:p>/g, ')')
    .replace(/<w:p\/>/g, 'P()')
    .replace(/<w:sdt>/g, 'SDT[')
    .replace(/<\/w:sdt>/g, ']')
    .replace(/<\/?w:sdtContent>/g, '');
}

const controls = (surface: PaginatedSurface) =>
  contentControlsIn(surface.session.part().root).length;
const rejection = (surface: PaginatedSurface) => surface.state().lastRejection ?? null;

const gestures = {
  Backspace: (surface: PaginatedSurface) => surface.deleteBackward(),
  Delete: (surface: PaginatedSurface) => surface.deleteForward(),
  'the delete command': (surface: PaginatedSurface) => void surface.deleteSelection(),
} as const;

for (const lock of [undefined, 'sdtLocked'] as const) {
  describe(`a ${lock ?? 'unlocked'} block control`, () => {
    for (const [name, press] of Object.entries(gestures)) {
      test(`${name} over all of its text keeps the control and its first and last paragraph`, () => {
        const surface = mount(body(lock));
        select(surface, 1, 0, 2, 2);
        press(surface);
        expect(rejection(surface)).toBeNull();
        expect(shape(surface)).toBe('P(one)SDT[P()P()]P(two)');
        const [first] = surface.session.paragraphIds().slice(1);
        expect(surface.state().selection.head).toEqual({ paragraphId: first!, offset: 0 });
      });
    }

    test('typing over all of its text keeps the control and joins its paragraphs', () => {
      const surface = mount(body(lock));
      select(surface, 1, 0, 2, 2);
      surface.insertPlainText('X');
      expect(rejection(surface)).toBeNull();
      expect(shape(surface)).toBe('P(one)SDT[P(X)]P(two)');
    });

    test('a deletion from the start of the first paragraph into the second keeps both', () => {
      const surface = mount(body(lock));
      select(surface, 1, 0, 2, 1);
      surface.deleteForward();
      expect(shape(surface)).toBe('P(one)SDT[P()P(2)]P(two)');
    });

    test('a three-paragraph control loses its middle paragraph', () => {
      const surface = mount(p('one') + sdt(p('S1') + p('S2') + p('S3'), lock) + p('two'));
      select(surface, 1, 0, 3, 2);
      surface.deleteBackward();
      expect(shape(surface)).toBe('P(one)SDT[P()P()]P(two)');
    });

    test('in a table cell, and in a cell that holds only the control', () => {
      const cell = mount(p('before') + table(body(lock)) + p('after'));
      select(cell, 2, 0, 3, 2);
      cell.deleteForward();
      expect(shape(cell)).toBe('P(before)TC{P(one)SDT[P()P()]P(two)}P(after)');

      const only = mount(p('before') + table(sdt(p('S1') + p('S2'), lock)) + p('after'));
      select(only, 1, 0, 2, 2);
      only.deleteForward();
      expect(shape(only)).toBe('P(before)TC{SDT[P()P()]}P(after)');
    });
  });
}

describe('around the rule', () => {
  test('a deletion from the middle of the first paragraph keeps both paragraphs', () => {
    // A paragraph mark goes only with its whole paragraph (#2400).
    const surface = mount(body());
    select(surface, 1, 1, 2, 1);
    surface.deleteForward();
    expect(shape(surface)).toBe('P(one)SDT[P(S)P(2)]P(two)');
  });

  test('a range that covers the control and text outside it still removes the control', () => {
    const surface = mount(body());
    select(surface, 0, 1, 3, 1);
    surface.deleteForward();
    expect(controls(surface)).toBe(0);
    // The edge paragraphs keep their marks (#2400).
    expect(surface.session.bodyText()).toBe('o\nwo');
  });

  test('an sdtLocked control that a range covers is still refused', () => {
    const surface = mount(body('sdtLocked'));
    select(surface, 0, 1, 3, 1);
    surface.deleteForward();
    expect(rejection(surface)).not.toBeNull();
    expect(shape(surface)).toBe('P(one)SDT[P(S1)P(S2)]P(two)');
  });

  test('a document with a prompt elsewhere follows the same rule', () => {
    // A control showing its prompt routes the deletion keys through the prompt rule first.
    const prompt =
      '<w:p><w:sdt><w:sdtPr><w:id w:val="9"/><w:showingPlcHdr/></w:sdtPr><w:sdtContent>' +
      '<w:r><w:t>Click here</w:t></w:r></w:sdtContent></w:sdt></w:p>';
    const surface = mount(body() + prompt);
    select(surface, 1, 0, 2, 2);
    surface.deleteBackward();
    expect(shape(surface).startsWith('P(one)SDT[P()P()]P(two)')).toBe(true);
  });

  test('suggesting: the deletion is tracked and the control stays', () => {
    const surface = mount(body(), { editingMode: 'suggest', author: 'Reviewer' });
    select(surface, 1, 0, 2, 2);
    surface.deleteForward();
    expect(rejection(surface)).toBeNull();
    expect(controls(surface)).toBe(1);
    const xml = serializeOoxmlPart(surface.session.part());
    expect(xml).toContain('<w:del ');
    expect(xml).toContain('<w:sdt>');
  });

  test('undo restores the text, redo empties the control again, and the save keeps it', () => {
    const surface = mount(body());
    select(surface, 1, 0, 2, 2);
    surface.deleteBackward();
    surface.undo();
    expect(shape(surface)).toBe('P(one)SDT[P(S1)P(S2)]P(two)');
    surface.redo();
    expect(shape(surface)).toBe('P(one)SDT[P()P()]P(two)');

    const saved = surface.save();
    const xml = strFromU8(unzipSync(new Uint8Array(saved))['word/document.xml']!);
    expect(xml).toContain('<w:sdt>');
    const reopened = mount(new Uint8Array(saved));
    expect(shape(reopened)).toBe('P(one)SDT[P()P()]P(two)');
    reopened.setSelection({
      anchor: { paragraphId: reopened.session.paragraphIds()[1]!, offset: 0 },
      head: { paragraphId: reopened.session.paragraphIds()[1]!, offset: 0 },
    });
    reopened.insertPlainText('new');
    expect(shape(reopened)).toBe('P(one)SDT[P(new)P()]P(two)');
  });
});
