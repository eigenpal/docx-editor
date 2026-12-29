// A table positioned by the text frame its cell paragraphs share (`w:framePr`, CT_FramePr,
// ECMA-376 Part 1, 17.3.1.11) stays whole until it reaches below the page edge, in every mode.
// From mode 15, a table with its own `w:tblpPr` (CT_TblPPr, 17.4.57) breaks at the bottom margin.
// Letter page, 36pt margins: the text ends at 756pt and the page at 792pt, both from the page top.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { SemanticLayout, TableFragmentRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MARGIN = 36;
const SECT =
  '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="360" w:footer="360" w:gutter="0"/></w:sectPr>';

type Anchor = 'page' | 'margin';

/** A frame at `top` points from the page top. */
const frameAt = (top: number, anchor: Anchor = 'page') =>
  `<w:framePr w:hSpace="187" w:wrap="around" w:vAnchor="${anchor}" w:hAnchor="page" w:x="735" w:y="${offset(top, anchor)}"/>`;
/** The same position as the table's own `w:tblpPr`. */
const floatAt = (top: number, anchor: Anchor = 'page') =>
  `<w:tblpPr w:leftFromText="187" w:rightFromText="187" w:vertAnchor="${anchor}" w:horzAnchor="page" w:tblpX="736" w:tblpY="${offset(top, anchor) + 1}"/>`;
const offset = (top: number, anchor: Anchor) =>
  Math.round((top - (anchor === 'margin' ? MARGIN : 0)) * 20);

const paragraph = (text: string, properties = '') =>
  `<w:p><w:pPr>${properties}<w:spacing w:before="0" w:after="0" w:line="200" w:lineRule="exact"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;

/** A 21.6pt row and a 10pt row, unless `heights` says otherwise (in twips). */
function table({ frame = '', float = '', heights = [432, 200] }) {
  const row = (height: number, index: number) =>
    `<w:tr><w:trPr><w:trHeight w:val="${height}" w:hRule="atLeast"/></w:trPr>` +
    `<w:tc><w:tcPr><w:tcW w:w="10800" w:type="dxa"/></w:tcPr>${paragraph(`row ${index}`, frame)}</w:tc></w:tr>`;
  return (
    `<w:tbl><w:tblPr>${float}<w:tblW w:w="10800" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>` +
    `<w:tblGrid><w:gridCol w:w="10800"/></w:tblGrid>${heights.map(row).join('')}</w:tbl>`
  );
}

function layoutOf(
  content: string,
  options: Partial<Parameters<typeof layoutSemanticDocument>[2]> = {}
) {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${paragraph('lead')}${content}${paragraph('tail')}${paragraph('next', '<w:pageBreakBefore/>')}${SECT}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  return layoutSemanticDocument(result.part, 1, {
    measurer: createFixedMeasurer(6, 10),
    compatibilityMode: 15,
    ...options,
  });
}

/** Page, top from the page edge, and row count of each table fragment. */
const fragments = (layout: SemanticLayout) =>
  layout.pages.flatMap((page, index) =>
    page.fragments
      .filter((fragment): fragment is TableFragmentRecord => fragment.kind === 'table')
      .map((fragment) => ({
        page: index,
        top: fragment.box.y + MARGIN,
        rows: fragment.rows.length,
        bottom: fragment.box.y + fragment.box.height + MARGIN,
      }))
  );

describe('a table in a page- or margin-anchored text frame', () => {
  const tall = Array<number>(40).fill(432);
  // The last top ends the 31.6pt table exactly at the page edge.
  const tops = [724, 725, 729.25, 733, 738, 754, 760.4];

  test.each(tops)('stays whole at %d pt and adds no page', (top) => {
    for (const compatibilityMode of [14, 15])
      for (const anchor of ['page', 'margin'] as const) {
        const layout = layoutOf(table({ frame: frameAt(top, anchor) }), { compatibilityMode });
        const [placed, ...rest] = fragments(layout);
        expect(rest).toEqual([]);
        expect(placed).toMatchObject({ page: 0, rows: 2 });
        // A frame offset sits one twip below its authored value.
        expect(Math.abs(placed!.top - top)).toBeLessThanOrEqual(0.051);
        // The paragraph after the page break opens the second page.
        expect(layout.pages).toHaveLength(2);
      }
  });

  test('moves up to end at the page edge when it would reach below it', () => {
    // Three 21.6pt rows from 730pt would end at 794.8pt.
    const layout = layoutOf(table({ frame: frameAt(730), heights: [432, 432, 432] }));
    const placed = fragments(layout);
    expect(placed).toHaveLength(1);
    expect(placed[0]).toMatchObject({ page: 0, rows: 3 });
    expect(placed[0]!.bottom).toBeCloseTo(792, 5);
  });

  test('taller than the room, its first part reaches past the margin and stops at the page edge', () => {
    const placed = fragments(layoutOf(table({ frame: frameAt(300), heights: tall })));
    expect(placed.length).toBeGreaterThan(1);
    expect(placed.reduce((sum, { rows }) => sum + rows, 0)).toBe(tall.length);
    expect(placed[0]!.page).toBe(0);
    expect(placed[0]!.bottom).toBeGreaterThan(756);
    expect(placed[0]!.bottom).toBeLessThanOrEqual(792.001);
    // Later parts keep to the text area.
    expect(placed[1]!.top).toBeCloseTo(MARGIN, 5);
  });

  test('breaks exactly as the same frame does in an earlier mode', () => {
    const content = table({ frame: frameAt(300), heights: tall });
    expect(fragments(layoutOf(content))).toEqual(
      fragments(layoutOf(content, { compatibilityMode: 14 }))
    );
  });

  test('a footnote reserve neither splits a table above the page edge nor lets a part cross it', () => {
    const pageBottomReserves = new Map([[0, 20]]);
    const whole = fragments(layoutOf(table({ frame: frameAt(729.25) }), { pageBottomReserves }));
    expect(whole).toHaveLength(1);
    // The first part of a table that breaks ends above the notes, at 756 - 20.
    const broken = fragments(
      layoutOf(table({ frame: frameAt(690), heights: Array<number>(6).fill(432) }), {
        pageBottomReserves,
      })
    );
    expect(broken.length).toBeGreaterThan(1);
    expect(broken[0]!.bottom).toBeLessThanOrEqual(736.001);
  });
});

describe('a table with its own position', () => {
  test.each([725, 729.25, 733])('breaks at the bottom margin at %d pt from mode 15', (top) => {
    for (const anchor of ['page', 'margin'] as const) {
      // Its own w:tblpPr wins over a frame that its cell paragraphs also share.
      for (const frame of ['', frameAt(top, anchor)]) {
        const content = table({ float: floatAt(top, anchor), frame });
        const layout = layoutOf(content);
        expect(fragments(layout).map(({ page, rows }) => [page, rows])).toEqual([
          [0, 1],
          [1, 1],
        ]);
        expect(layout.pages).toHaveLength(3);
        // Earlier modes keep it whole above the page edge.
        expect(fragments(layoutOf(content, { compatibilityMode: 14 }))).toHaveLength(1);
      }
    }
  });

  test('stays whole above the bottom margin', () => {
    expect(fragments(layoutOf(table({ float: floatAt(724) })))).toHaveLength(1);
  });
});

test('a table whose cells do not all share the frame stays in the text flow', () => {
  const mixed = table({ frame: frameAt(729.25) }).replace(/<w:framePr[^>]*>(?!.*<w:framePr)/, '');
  const [placed] = fragments(layoutOf(mixed));
  expect(placed).toMatchObject({ page: 0, rows: 2 });
  expect(placed!.top).toBeCloseTo(MARGIN + 10, 5);
});
