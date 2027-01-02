// Cut of all of a content control's content removes the control.
//
// Backspace and Delete over all of a control's content keep the control, emptied (#2399). Cut of
// the same selection takes the control too (`sdt`, ECMA-376 Part 1 §17.5.2.29 `CT_SdtBlock` and
// §17.5.2.31 `CT_SdtRun`): a block control leaves one empty paragraph in its place, and an inline
// control leaves nothing. An `sdtLocked` control (`lock`, §17.5.2.23, `ST_Lock` §17.18.49) cannot
// be removed, so Cut keeps it emptied, as Delete does.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { contentControlsIn, serializeOoxmlPart } from '@docx-editor.dev/core/store';
import type { ScaleMutableSurface } from '../paginated-surface-contract.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { createClipboardHandlers } from '../surface-input.ts';
import { moveSelectedText } from '../surface-text-move.ts';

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

/** A Cut through the clipboard handler, as the browser's cut event reaches it. */
function cut(surface: PaginatedSurface): string {
  let copied = '';
  const event = {
    target: null,
    preventDefault: () => {},
    clipboardData: {
      setData: (type: string, value: string) => {
        if (type === 'text/plain') copied = value;
      },
      getData: () => '',
    },
  } as unknown as ClipboardEvent;
  createClipboardHandlers(surface).onCut(event);
  return copied;
}

describe('Cut of all of a control content', () => {
  test('removes a block control and leaves one empty paragraph', () => {
    const surface = mount(body());
    select(surface, 1, 0, 2, 2);
    expect(cut(surface)).toContain('S1');
    expect(rejection(surface)).toBeNull();
    expect(shape(surface)).toBe('P(one)P()P(two)');
    expect(controls(surface)).toBe(0);
    const ids = surface.session.paragraphIds();
    expect(surface.state().selection.head).toEqual({ paragraphId: ids[1]!, offset: 0 });
  });

  test('removes a one-paragraph block control', () => {
    const surface = mount(p('one') + sdt(p('S1')) + p('two'));
    select(surface, 1, 0, 1, 2);
    cut(surface);
    expect(shape(surface)).toBe('P(one)P()P(two)');
  });

  test('removes a block control in a table cell and keeps the cell paragraph', () => {
    const surface = mount(p('before') + table(sdt(p('S1') + p('S2'))) + p('after'));
    select(surface, 1, 0, 2, 2);
    cut(surface);
    expect(shape(surface)).toBe('P(before)TC{P()}P(after)');
  });

  test('removes an inline control and its content', () => {
    const inline =
      '<w:p><w:r><w:t xml:space="preserve">one </w:t></w:r>' +
      sdt('<w:r><w:t>S1</w:t></w:r>') +
      '<w:r><w:t xml:space="preserve"> two</w:t></w:r></w:p>';
    const surface = mount(inline + p('next'));
    select(surface, 0, 4, 0, 6);
    cut(surface);
    expect(controls(surface)).toBe(0);
    expect(surface.session.bodyText().split('\n')[0]).toBe('one  two');
    const first = surface.session.paragraphIds()[0]!;
    expect(surface.state().selection.head).toEqual({ paragraphId: first, offset: 4 });
  });

  test('keeps an sdtLocked control, emptied, as Delete does', () => {
    const surface = mount(body('sdtLocked'));
    select(surface, 1, 0, 2, 2);
    cut(surface);
    expect(shape(surface)).toBe('P(one)SDT[P()P()]P(two)');
  });

  test('keeps the control when the selection holds only part of its content', () => {
    const surface = mount(body());
    select(surface, 1, 0, 2, 1);
    cut(surface);
    expect(controls(surface)).toBe(1);
  });

  test('Delete over the same selection still keeps the control', () => {
    const surface = mount(body());
    select(surface, 1, 0, 2, 2);
    surface.deleteForward();
    expect(shape(surface)).toBe('P(one)SDT[P()P()]P(two)');
  });

  test('undo restores the control and its text; redo removes it again', () => {
    const surface = mount(body());
    const before = shape(surface);
    select(surface, 1, 0, 2, 2);
    cut(surface);
    surface.undo();
    expect(shape(surface)).toBe(before);
    surface.redo();
    expect(shape(surface)).toBe('P(one)P()P(two)');
  });

  test('suggesting mode proposes the deletion and keeps the control', () => {
    const surface = mount(body(), { editingMode: 'suggest', author: 'Ada' });
    select(surface, 1, 0, 2, 2);
    cut(surface);
    expect(controls(surface)).toBe(1);
    expect(serializeOoxmlPart(surface.session.part())).toContain('<w:del ');
  });
});

// The rules for a placeholder (`showingPlcHdr`, §17.5.2.39) read the whole document, so a
// placeholder outside the selection must not change what Cut and a text drag remove.
describe('Cut beside a control that shows its placeholder', () => {
  const prompt = `<w:p>${sdt(
    '<w:r><w:rPr><w:rStyle w:val="PlaceholderText"/></w:rPr><w:t>Hint</w:t></w:r>'
  ).replace('</w:sdtPr>', '<w:showingPlcHdr/><w:text/></w:sdtPr>')}</w:p>`;
  const promptShape = 'P(SDT[<w:rPr><w:rStyle w:val="PlaceholderText"/></w:rPr>Hint])';
  const field = (content: string) =>
    `<w:p><w:r><w:t xml:space="preserve">one </w:t></w:r>${sdt(content)}` +
    '<w:r><w:t xml:space="preserve"> two</w:t></w:r></w:p>';
  const value = '<w:r><w:t>S1</w:t></w:r>';

  test.each([
    ['an inline control', field(value), 4, 0, 6, 'P(one  two)'],
    ['a control in a control', field(sdt(value)), 4, 0, 6, 'P(one  two)'],
    ['a block control', sdt(p('S1') + p('S2')), 0, 1, 2, 'P()'],
    ['a word and its space', p('one two three'), 4, 0, 7, 'P(one three)'],
  ])('removes %s', (_, content, from, last, to, expected) => {
    const surface = mount(content + prompt);
    const before = shape(surface);
    select(surface, 0, from, last, to);
    cut(surface);
    expect(rejection(surface)).toBeNull();
    expect(shape(surface)).toBe(expected + promptShape);
    surface.undo();
    expect(shape(surface)).toBe(before);
  });

  test('a cut that reaches into the placeholder still takes all of it', () => {
    const surface = mount(prompt.replace('<w:p>', '<w:p><w:r><w:t>one</w:t></w:r>'));
    select(surface, 0, 1, 0, 5);
    cut(surface);
    expect(shape(surface)).toBe('P(o)');
  });

  test('a text drag keeps its single write', () => {
    const surface = mount(p('one two') + prompt + p('end'));
    select(surface, 0, 0, 0, 3);
    const landed: string[] = [];
    const lane = surface as ScaleMutableSurface;
    const moveFragment = lane.moveFragment!;
    lane.moveFragment = (input) => {
      const result = moveFragment(input);
      landed.push(result);
      return result;
    };
    const host = {
      surface,
      paragraphOrder: () => surface.session.paragraphIds(),
      copy: () => surface.copyFlavours(),
    };
    const end = { paragraphId: surface.session.paragraphIds()[2]!, offset: 3 };
    expect(moveSelectedText(host, end, false)).toEqual({ ok: true, outcome: 'moved' });
    expect(landed).toEqual(['moved']);
  });
});
