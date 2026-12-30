// A hyperlink or a nested control over an inline content control keeps that control whole.
//
// Cutting a `w:sdt` (CT_SdtRun, ECMA-376 Part 1, 17.5.2.31) around the new wrapper leaves two
// controls with one `w:id`, which must be unique (17.5.2.18). The wrapper goes around the whole
// control or inside a rich text control, and the store refuses every other range.

import { describe, expect, test } from 'bun:test';
import { applyTreeOp } from '../store/tree-op-apply.ts';
import { apply, paragraphId, part, xml } from './tracked-edit-fixture.ts';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const sdt = (id: number, properties: string, content: string) =>
  `<w:sdt><w:sdtPr><w:id w:val="${id}"/>${properties}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
/** `ab` + control(`cdefgh`) + `ij`: the control covers offsets 2 to 8. */
const withControl = (properties: string) =>
  part(`<w:p>${run('ab')}${sdt(5, properties, run('cdefgh'))}${run('ij')}</w:p>`);

type Source = ReturnType<typeof part>;
const linkOp = (source: Source, start: number, end: number) =>
  ({
    op: 'insertHyperlink',
    paragraphId: paragraphId(source),
    start,
    end,
    anchor: 'here',
  }) as const;

/** The element names of the body, without properties: `p(r sdt(sdtContent(r)) r)`. */
function outline(source: Source): string {
  return xml(source)
    .replace(/<w:(sdtPr|rPr)>.*?<\/w:\1>/g, '')
    .replace(/^.*<w:body>|<\/w:body>.*$/gs, '')
    .replace(/<w:t[ >][^<]*?(?:>)?([^<>]*)<\/w:t>/g, '$1')
    .replace(/<w:r>|<\/w:r>/g, '|')
    .replace(/<w:hyperlink[^>]*>/g, '[')
    .replace(/<\/w:hyperlink>/g, ']')
    .replace(/<w:sdt><w:sdtContent>/g, '{')
    .replace(/<\/w:sdtContent><\/w:sdt>/g, '}')
    .replace(/<\/?w:p[^>]*>/g, '')
    .replace(/\|/g, '');
}

describe('a hyperlink over an inline content control', () => {
  for (const properties of ['', '<w:richText/>', '<w:lock w:val="sdtLocked"/>']) {
    test(`goes inside a rich text control (${properties || 'untyped'})`, () => {
      const source = withControl(properties);
      for (const [start, end, expected] of [
        [4, 6, 'ab{cd[ef]gh}ij'],
        [2, 5, 'ab{[cde]fgh}ij'],
        [5, 8, 'ab{cde[fgh]}ij'],
      ] as const) {
        const linked = apply(source, linkOp(source, start, end));
        expect(outline(linked)).toBe(expected);
        expect(xml(linked).split('<w:id w:val="5"/>')).toHaveLength(2);
      }
    });
  }

  for (const properties of [
    '<w:text/>',
    '<w:date/>',
    '<w:dropDownList/>',
    '<w:comboBox/>',
    '<w:showingPlcHdr/>',
  ]) {
    test(`refuses part of a single-value control or a prompt (${properties})`, () => {
      const source = withControl(properties);
      for (const [start, end] of [
        [4, 6],
        [2, 5],
        [5, 8],
      ] as const) {
        expect(applyTreeOp(source, linkOp(source, start, end))).toMatchObject({
          ok: false,
          reason: 'indivisible-content',
        });
      }
    });
  }

  for (const properties of ['<w:richText/>', '<w:text/>']) {
    test(`refuses a range across the edge of a control (${properties})`, () => {
      const source = withControl(properties);
      for (const [start, end] of [
        [0, 5],
        [5, 10],
      ] as const) {
        expect(applyTreeOp(source, linkOp(source, start, end))).toMatchObject({
          ok: false,
          reason: 'indivisible-content',
        });
      }
    });

    test(`wraps a control that the range covers (${properties})`, () => {
      const source = withControl(properties);
      expect(outline(apply(source, linkOp(source, 2, 8)))).toBe('ab[{cdefgh}]ij');
      expect(outline(apply(source, linkOp(source, 1, 9)))).toBe('a[b{cdefgh}i]j');
    });

    test(`leaves a control that the range only touches (${properties})`, () => {
      const source = withControl(properties);
      expect(outline(apply(source, linkOp(source, 0, 2)))).toBe('[ab]{cdefgh}ij');
      expect(outline(apply(source, linkOp(source, 8, 10)))).toBe('ab{cdefgh}[ij]');
    });
  }

  test('uses the innermost control that holds the range', () => {
    const nested = (properties: string) =>
      part(`<w:p>${sdt(1, '', run('ab') + sdt(2, properties, run('cdef')) + run('gh'))}</w:p>`);
    const rich = nested('');
    expect(outline(apply(rich, linkOp(rich, 3, 5)))).toBe('{ab{c[de]f}gh}');
    expect(outline(apply(rich, linkOp(rich, 1, 7)))).toBe('{a[b{cdef}g]h}');
    const plain = nested('<w:text/>');
    expect(outline(apply(plain, linkOp(plain, 2, 6)))).toBe('{ab[{cdef}]gh}');
    expect(applyTreeOp(plain, linkOp(plain, 3, 5))).toMatchObject({
      reason: 'indivisible-content',
    });
  });

  test('wraps two adjacent controls, and refuses a part of either', () => {
    const source = part(
      `<w:p>${sdt(1, '<w:text/>', run('abc'))}${sdt(2, '<w:text/>', run('def'))}</w:p>`
    );
    expect(outline(apply(source, linkOp(source, 0, 6)))).toBe('[{abc}{def}]');
    expect(outline(apply(source, linkOp(source, 3, 6)))).toBe('{abc}[{def}]');
    expect(applyTreeOp(source, linkOp(source, 0, 4))).toMatchObject({
      reason: 'indivisible-content',
    });
  });

  test('keeps a control in a tracked insertion whole', () => {
    const source = part(
      `<w:p>${run('ab')}<w:ins w:id="9" w:author="Ada" w:date="2026-01-02T03:04:05Z">${sdt(5, '', run('cdefgh'))}</w:ins></w:p>`
    );
    const linked = xml(apply(source, linkOp(source, 4, 6)));
    expect(linked.split('<w:sdt>')).toHaveLength(2);
    expect(linked.split('<w:ins ')).toHaveLength(2);
    expect(linked).toMatch(/<w:sdtContent>.*<w:hyperlink .*<\/w:hyperlink>.*<\/w:sdtContent>/);
  });

  test('a link in a control can be retargeted and removed', () => {
    const source = withControl('');
    const linked = apply(source, linkOp(source, 4, 6));
    const find = (node: Source['root'] | Source['root']['children'][number]): string | null => {
      if (node.kind === 'textValue') return null;
      if (node.kind === 'hyperlink') return node.id;
      for (const child of node.children) {
        const found = find(child);
        if (found) return found;
      }
      return null;
    };
    const linkId = find(linked.root)!;
    const moved = apply(linked, { op: 'setHyperlinkTarget', linkId, anchor: 'there' });
    expect(xml(moved)).toContain('w:anchor="there"');
    expect(outline(apply(moved, { op: 'removeHyperlink', linkId }))).toBe('ab{cdefgh}ij');
  });
});

describe('an inline control inserted at an inline content control', () => {
  const insert = (source: Source, offset: number) =>
    ({
      op: 'insertInlineContentControl',
      paragraphId: paragraphId(source),
      offset,
      tag: 'acme:ref?id=1',
      text: 'REF',
    }) as const;

  test('nests inside a rich text control', () => {
    const source = withControl('');
    const next = apply(source, insert(source, 5));
    expect(outline(next)).toBe('ab{cde{REF}fgh}ij');
    expect(xml(next).split('<w:id w:val="5"/>')).toHaveLength(2);
  });

  test('refuses inside a plain text control, and goes beside it at an edge', () => {
    const source = withControl('<w:text/>');
    expect(applyTreeOp(source, insert(source, 5))).toMatchObject({
      ok: false,
      reason: 'indivisible-content',
    });
    expect(outline(apply(source, insert(source, 2)))).toBe('ab{REF}{cdefgh}ij');
    expect(outline(apply(source, insert(source, 8)))).toBe('ab{cdefgh}{REF}ij');
  });
});
