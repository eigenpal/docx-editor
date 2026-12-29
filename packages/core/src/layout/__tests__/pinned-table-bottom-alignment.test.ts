// The part of a breaking table that `w:tblpYSpec="bottom"` aligns to the bottom margin
// (`table-pinned-break.ts`). ECMA-376 Part 1: w:tblpPr (CT_TblPPr, §17.4.57), w:tblpYSpec
// (ST_YAlign, §22.9.2.20), w:vertAnchor (ST_VAnchor, §17.18.100), w:cantSplit (CT_OnOff, §17.4.6),
// w:trHeight (CT_Height, §17.4.80).
//
// Letter page with 1in margins: the body is 648pt tall, and the page edge is 720pt down it. Two
// 12pt lines come first, so 624pt are left for the first part. All lines are exact 12pt lines.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import {
  resolveEndnoteProperties,
  resolveFootnoteProperties,
} from '../../store/package/note-properties.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { SemanticLayout } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const KEPT = '<w:cantSplit/>';
const BOTTOM = 'w:vertAnchor="margin" w:tblpYSpec="bottom"';

function partOf(root: 'document' | 'footnotes', content: string) {
  const result = readOoxmlPart(`<w:${root} xmlns:w="${W}">${content}</w:${root}>`, {
    name: `/word/${root}.xml`,
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const paragraph = (text: string, run = '') =>
  '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr>' +
  `<w:r><w:t>${text}</w:t></w:r>${run}</w:p>`;

interface Row {
  readonly lines: number;
  readonly trPr?: string;
}

const table = (position: string, rows: readonly Row[]) =>
  `<w:tbl><w:tblPr><w:tblpPr w:horzAnchor="margin" ${position}/><w:tblW w:type="dxa" w:w="9360"/>` +
  '<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid>' +
  rows
    .map(
      ({ lines, trPr = '' }, row) =>
        `<w:tr><w:trPr>${trPr}</w:trPr><w:tc><w:tcPr><w:tcW w:type="dxa" w:w="9360"/></w:tcPr>` +
        Array.from({ length: lines }, (_, line) => paragraph(`R${row}L${line}`)).join('') +
        '</w:tc></w:tr>'
    )
    .join('') +
  '</w:tbl>';

function layoutOf(position: string, rows: readonly Row[], { mode = 15, note = false } = {}) {
  const cite = note ? '<w:r><w:footnoteReference w:id="1"/></w:r>' : '';
  const document = partOf(
    'document',
    `<w:body>${paragraph('A')}${paragraph('B', cite)}${table(position, rows)}${paragraph('Tail')}` +
      '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" ' +
      'w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body>'
  );
  const measurer = createFixedMeasurer();
  const footnoteProps = resolveFootnoteProperties(undefined, undefined);
  const endnoteProps = resolveEndnoteProperties(undefined, undefined);
  return layoutSemanticDocument(document, 0, {
    measurer,
    compatibilityMode: mode,
    producer: 'bottom-alignment',
    ...(note
      ? {
          notes: {
            footnotesPart: partOf(
              'footnotes',
              `<w:footnote w:id="1">${paragraph('Note')}</w:footnote>`
            ),
            endnotesPart: null,
            footnotePropsBySection: [footnoteProps],
            endnotePropsBySection: [endnoteProps],
            documentFootnoteProps: footnoteProps,
            documentEndnoteProps: endnoteProps,
            measurer,
            producer: 'bottom-alignment',
          },
        }
      : {}),
  });
}

/** Every table fragment as `[page, top, lines of each row]`. */
const fragmentsOf = (layout: SemanticLayout) =>
  layout.pages.flatMap((page, index) =>
    page.fragments.flatMap((fragment) =>
      fragment.kind === 'table'
        ? [
            [
              index,
              Math.round(fragment.box.y * 100) / 100,
              fragment.rows.map((row) =>
                row.cells[0]!.blocks.reduce(
                  (sum, block) => sum + (block.kind === 'paragraph' ? block.lines.length : 0),
                  0
                )
              ),
            ] as const,
          ]
        : []
    )
  );

// 40 lines take 480pt. The 144pt below them hold 12 lines of the 192pt second row. The third row
// makes the table taller than the page.
const rowsWith = (trPr: string): Row[] => [
  { lines: 40, trPr: KEPT },
  { lines: 16, trPr },
  { lines: 20, trPr: KEPT },
];
const filled = [
  [0, 24, [40, 12]],
  [1, 0, [4, 20]],
];

describe('a breaking table aligned to the bottom margin in mode 15', () => {
  test.each([BOTTOM, 'w:tblpYSpec="bottom"', `${BOTTOM} w:tblpY="9001"`])(
    'counts the lines of a w:cantSplit row that fit: %s',
    (position) => {
      expect(fragmentsOf(layoutOf(position, rowsWith(KEPT)))).toEqual(filled);
    }
  );

  test('starts where the same table without w:cantSplit starts', () => {
    expect(fragmentsOf(layoutOf(BOTTOM, rowsWith('')))).toEqual(filled);
  });

  test.each(['', KEPT])('leaves out a row whose minimum does not fit: %p', (kept) => {
    const rows = rowsWith(`${kept}<w:trHeight w:hRule="atLeast" w:val="3840"/>`);
    expect(fragmentsOf(layoutOf(BOTTOM, rows))).toEqual([
      [0, 168, [40]],
      [1, 0, [16, 20]],
    ]);
  });

  test('counts a w:cantSplit row whose minimum fits', () => {
    const rows = rowsWith(`${KEPT}<w:trHeight w:hRule="atLeast" w:val="2000"/>`);
    expect(fragmentsOf(layoutOf(BOTTOM, rows))).toEqual(filled);
  });

  test('keeps the last whole row above a footnote', () => {
    // The footnote and its separator take 24pt, so 600pt are left. That holds two rows and ten
    // lines of the third. The table still aligns to the margin: 648 - 600 = 48. Without those
    // lines it would start at 168, and its second row would not fit above the footnote.
    const rows = [20, 20, 16, 20].map((lines) => ({ lines, trPr: KEPT }));
    expect(fragmentsOf(layoutOf(BOTTOM, rows, { note: true }))).toEqual([
      [0, 48, [20, 20, 8]],
      [1, 0, [8, 20]],
    ]);
  });
});

test.each([14, 15])('a numeric offset still leaves out a w:cantSplit row in mode %p', (mode) => {
  // The 480pt first part ends at the page edge: 720 - 480 = 240. With 12 more lines it would
  // start at 96, as it does when the second row can split.
  const topOf = (trPr: string) =>
    fragmentsOf(layoutOf('w:vertAnchor="margin" w:tblpY="8001"', rowsWith(trPr), { mode }))[0]![1];
  expect(topOf(KEPT)).toBe(240);
  expect(topOf('')).toBe(96);
});
