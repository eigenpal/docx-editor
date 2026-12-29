// An explicit zero multiple: `w:line="0"` with `w:lineRule="auto"` on one `w:spacing` (CT_Spacing,
// ECMA-376 Part 1 §17.3.1.33; ST_LineSpacingRule, §17.18.48). The clauses do not define the
// height. It is measured: the line takes no visible height, as `w:line="1"` does.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import {
  buildStyleCascadeTable,
  createFixedMeasurer,
  layoutSemanticDocument,
  linesOf,
  paragraphLineSpacing,
} from '../index.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const NBSP = '\u00a0';
// The fixed measurer gives an 11pt line a 14pt box.
const measurer = createFixedMeasurer(6, 14);
const LEAST = 14 / 240;
// Pinned so the fixture does not take the application defaults for omitted docDefaults.
const DOC_DEFAULTS =
  '<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults>';
const ZERO = '<w:spacing w:before="0" w:after="0" w:line="0" w:lineRule="auto"/>';

function part(xml: string, name: string) {
  const parsed = readOoxmlPart(xml, { name, contentType: 'application/xml' });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.part;
}
const paragraph = (text: string, pPr = '', size = 22) =>
  `<w:p><w:pPr>${pPr}<w:rPr><w:sz w:val="${size}"/></w:rPr></w:pPr>` +
  (text
    ? `<w:r><w:rPr><w:sz w:val="${size}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`
    : '') +
  '</w:p>';
const section = (grid = '') =>
  '<w:sectPr><w:pgSz w:w="6000" w:h="3000"/>' +
  `<w:pgMar w:top="200" w:right="200" w:bottom="200" w:left="200"/>${grid}</w:sectPr>`;
function lay(body: string, styles = '') {
  return layoutSemanticDocument(
    part(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, '/word/document.xml'),
    1,
    {
      measurer,
      styleCascade: buildStyleCascadeTable(
        part(`<w:styles xmlns:w="${W}">${DOC_DEFAULTS}${styles}</w:styles>`, '/word/styles.xml')
          .root
      ),
    }
  );
}
const heights = (body: string, styles = '') =>
  linesOf(lay(body, styles)).map((line) => line.box.height);

describe('paragraphLineSpacing reads an explicit zero multiple', () => {
  const read = (...levels: Record<string, string>[]) =>
    paragraphLineSpacing(levels.map((attributes) => ({ localName: 'spacing', attributes })));
  const single = { rule: 'auto', value: 240 } as const;
  const least = { rule: 'auto', value: 1 } as const;

  test.each([
    ['one element', [{ line: '0', lineRule: 'auto' }]],
    ['a zero with a unit', [{ line: '0pt', lineRule: 'auto' }]],
    [
      'over inherited spacing',
      [
        { line: '259', lineRule: 'auto' },
        { line: '0', lineRule: 'auto' },
      ],
    ],
    [
      'over an inherited minimum',
      [
        { line: '0', lineRule: 'atLeast' },
        { line: '0', lineRule: 'auto' },
      ],
    ],
    ['under spacing that states neither', [{ line: '0', lineRule: 'auto' }, { after: '120' }]],
    [
      'under an unreadable line',
      [
        { line: '0', lineRule: 'auto' },
        { line: 'bad', lineRule: 'auto' },
      ],
    ],
    ['one 240th of a line', [{ line: '1', lineRule: 'auto' }]],
  ])('the least multiple: %s', (_name, levels) => {
    expect(read(...(levels as Record<string, string>[]))).toEqual(least);
  });

  test.each([
    ['no line', [{ lineRule: 'auto' }], single],
    ['no rule', [{ line: '0' }], single],
    ['an unknown rule', [{ line: '0', lineRule: 'other' }], single],
    ['a zero that states no rule', [{ line: '259', lineRule: 'auto' }, { line: '0' }], single],
    ['an unreadable line', [{ line: 'bad', lineRule: 'auto' }], single],
    ['a minimum of zero', [{ line: '0', lineRule: 'atLeast' }], single],
    ['an exact zero', [{ line: '0', lineRule: 'exact' }], single],
    ['a later minimum', [{ line: '0', lineRule: 'auto' }, { lineRule: 'atLeast' }], single],
    ['a later exact rule', [{ line: '0', lineRule: 'auto' }, { lineRule: 'exact' }], single],
    [
      'a later multiple',
      [{ line: '0', lineRule: 'auto' }, { line: '480' }],
      { rule: 'auto', value: 480 },
    ],
    ['a negative line', [{ line: '-72', lineRule: 'auto' }], { rule: 'exact', value: 3.6 }],
  ])('unaffected: %s', (_name, levels, expected) => {
    expect(read(...(levels as Record<string, string>[]))).toEqual(expected);
  });
});

describe('an explicit zero multiple in layout', () => {
  test.each([
    ['an empty paragraph', ''],
    ['a space', ' '],
    ['a no-break space', NBSP],
    ['a letter', 'X'],
  ])('%s lays out as one 240th of a line does', (_name, text) => {
    const body = (line: number) =>
      paragraph('Before') +
      paragraph(text, ZERO.replace('w:line="0"', `w:line="${line}"`)) +
      paragraph('After');
    const zero = lay(body(0));
    expect(linesOf(zero).map((line) => line.box)).toEqual(
      linesOf(lay(body(1))).map((line) => line.box)
    );
    expect(linesOf(zero)[1]!.box.height).toBeCloseTo(LEAST, 6);
  });

  test.each([12, 34])('the natural height scales at %d half-points', (size) => {
    const [zero, natural] = heights(paragraph('X', ZERO, size) + paragraph('X', '', size));
    expect(zero).toBeCloseTo(natural! / 240, 6);
  });

  test('justified text keeps the least height on every wrapped line', () => {
    const lines = heights(paragraph('word '.repeat(40), `${ZERO}<w:jc w:val="both"/>`) + section());
    expect(lines.length).toBeGreaterThan(2);
    for (const height of lines) expect(height).toBeCloseTo(LEAST, 6);
  });

  test('eight zero lines add almost nothing, and the space after stays', () => {
    const start = (spacing: string) =>
      linesOf(
        lay(paragraph('Before') + paragraph(NBSP, spacing).repeat(8) + paragraph('After'))
      ).at(-1)!.box.y;
    expect(start(ZERO)).toBeCloseTo(14 + 8 * LEAST, 6);
    expect(start(ZERO.replace('w:after="0"', 'w:after="120"'))).toBeCloseTo(
      14 + 8 * (LEAST + 6),
      6
    );
    expect(start(ZERO.replace('"auto"', '"atLeast"'))).toBe(14 * 9);
  });

  test('a style, a cell, and other rules', () => {
    const styles = `<w:style w:type="paragraph" w:styleId="Zero"><w:pPr>${ZERO}</w:pPr></w:style>`;
    const zero = '<w:pStyle w:val="Zero"/>';
    const lines = heights(
      paragraph('style', zero) +
        paragraph('later value', `${zero}<w:spacing w:line="480"/>`) +
        paragraph('minimum', '<w:spacing w:line="0" w:lineRule="atLeast"/>') +
        paragraph('exact', '<w:spacing w:line="0" w:lineRule="exact"/>') +
        paragraph('no rule', '<w:spacing w:line="0"/>') +
        paragraph('no spacing'),
      styles
    );
    expect(lines[0]).toBeCloseTo(LEAST, 6);
    expect(lines.slice(1)).toEqual([28, 14, 14, 14, 14]);
    const cell = heights(
      '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>' +
        `${paragraph('cell', ZERO)}${paragraph('cell')}</w:tc></w:tr></w:tbl>`
    );
    expect(cell[0]).toBeCloseTo(LEAST, 6);
    expect(cell[1]).toBe(14);
  });

  // CT_DocGrid, §17.6.5: a snapping line takes at least one 18pt pitch.
  test('a line grid keeps its whole steps', () => {
    const grid = section('<w:docGrid w:type="lines" w:linePitch="360"/>');
    const boxes = (pPr: string) =>
      linesOf(lay(paragraph('A', pPr) + paragraph('B', pPr) + grid)).map((line) => [
        line.box,
        line.baseline,
      ]);
    const plain = '<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>';
    expect(boxes(ZERO)).toEqual(boxes(plain));
    expect(heights(paragraph('A', ZERO) + grid)).toEqual([18]);
  });

  test('zero lines move down the page and continue on later pages', () => {
    const count = 60;
    // The 130pt page body holds 21 paragraphs with 6pt after each line.
    const layout = lay(
      Array.from({ length: count }, (_, index) =>
        paragraph(`${index}`, ZERO.replace('w:after="0"', 'w:after="120"'))
      ).join('') + section()
    );
    expect(layout.pages).toHaveLength(3);
    const texts = layout.pages.flatMap((page) =>
      page.fragments.flatMap((fragment) => {
        if (fragment.kind !== 'paragraph') throw new Error('Expected a paragraph');
        return fragment.lines.map((line) => line.spans.map((span) => span.text).join(''));
      })
    );
    expect(texts).toEqual(Array.from({ length: count }, (_, index) => `${index}`));
    for (const page of layout.pages) {
      const tops = page.fragments.map((fragment) => fragment.box.y);
      for (const [index, top] of tops.entries())
        if (index > 0) expect(top).toBeGreaterThan(tops[index - 1]!);
    }
  });

  test('zero lines without paragraph spacing still fill a page', () => {
    // 130pt holds 2228 lines of 14/240pt.
    const layout = lay(paragraph(NBSP, ZERO).repeat(2300) + section());
    expect(layout.pages).toHaveLength(2);
    expect(linesOf(layout)).toHaveLength(2300);
  });
});
