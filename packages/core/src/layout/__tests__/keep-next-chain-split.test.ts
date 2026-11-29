// `w:keepNext` chains that must leave a page (CT_OnOff, ECMA-376 Part 1 §17.3.1.15).
//
// A kept paragraph holds its LAST line on the page where the next paragraph opens. When the
// next block cannot open on this page, the kept paragraphs above it are read from the
// overflow back to the top of the page:
//
// - In compatibility mode 15 (`w:compatSetting`, §17.15.3.4), the nearest paragraph that may
//   split gives its last lines to the next page: two under `w:widowControl` (§17.3.1.44),
//   otherwise one. A paragraph may split without `w:keepLines` (§17.3.1.14) and with enough
//   lines for both sides. The paragraphs above it stay.
// - A paragraph that may not split moves whole, and the paragraph above it is read next.
// - When no paragraph gives lines, the chain moves from its head. A chain that starts the
//   page stays, so a page always keeps content.
// - Earlier modes never give lines: the chain moves from its head or stays.
//
// The height of the chain does not change this. The part of a paragraph that continues at
// the top of a page follows the same rule with its own line count. Sections with columns,
// heads after an out-of-flow block before mode 15, and chains with a member that anchors a
// floating object keep the earlier rule for a chain taller than a column or page: it does
// not move (`keep-next-floating-content.test.ts`).
//
// The page is 350pt by 210pt with 20pt margins: the body holds twelve exact 14pt lines.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, TreeDocumentStore, type OoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { createLayoutSession } from '../layout-session.ts';
import { keepNextGroupNeed, keepNextTailLines } from '../pagination-keeps.ts';
import { keepNextChains } from '../pagination-keep-chains.ts';
import { caretAt } from '../semantic-interaction.ts';
import type { PageGeometry, PageRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const measurer = createFixedMeasurer(6, 14);
const GEOMETRY: PageGeometry = {
  width: 350,
  height: 210,
  margin: { top: 20, right: 20, bottom: 20, left: 20 },
};
const SPACING = '<w:spacing w:before="0" w:after="0" w:line="280" w:lineRule="exact"/>';
const KEEP = '<w:keepNext/>';
const KEEP_LINES = '<w:keepLines/>';
const NO_WIDOW = '<w:widowControl w:val="0"/>';

/** One paragraph of `count` lines named `${name}1` to `${name}N`, via hard breaks. */
const para = (name: string, count: number, pPr = '') => {
  const runs = Array.from({ length: count }, (_, i) => `<w:t>${name}${i + 1}</w:t>`);
  return `<w:p><w:pPr>${pPr}${SPACING}</w:pPr><w:r>${runs.join('<w:br/>')}</w:r></w:p>`;
};

/** `count` one-line paragraphs named `${name}1` to `${name}N`. */
const singles = (name: string, count: number, pPr = '') =>
  Array.from(
    { length: count },
    (_, i) => `<w:p><w:pPr>${pPr}${SPACING}</w:pPr><w:r><w:t>${name}${i + 1}</w:t></w:r></w:p>`
  ).join('');

/** `names('A', 1, 4)` is `['A1', 'A2', 'A3', 'A4']`. */
const names = (name: string, from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `${name}${from + i}`);

const lay = (part: OoxmlPart, mode: number | undefined = 15, extra = {}) =>
  layoutSemanticDocument(part, 1, {
    measurer,
    geometry: GEOMETRY,
    compatibilityMode: mode,
    ...extra,
  });

/** The visible line texts of each page, in order. */
const pageLines = (pages: readonly PageRecord[]): string[][] =>
  pages.map((page) =>
    page.fragments.flatMap((fragment) =>
      fragment.kind === 'paragraph'
        ? fragment.lines.flatMap((line) => {
            const text = line.spans
              .map((span) => span.text)
              .join('')
              .trim();
            return text === '' ? [] : [text];
          })
        : []
    )
  );

const pagesOf = (body: string, mode?: number) => pageLines(lay(load(body), mode).pages);

/** A 5-line kept A, one kept one-line M, and a 3-line B that ends the chain. */
const chainOfThree = (aPr = KEEP) => para('A', 5, aPr) + para('M', 1, KEEP) + para('B', 3);

describe('mode 15: a kept paragraph gives its last lines when its chain must leave the page', () => {
  test('in a chain of three, the first paragraph keeps its first lines and gives two', () => {
    // F 1-6, A 7-11, M 12: B cannot open. M cannot split, so A gives its last two lines.
    expect(pagesOf(singles('F', 6) + chainOfThree())).toEqual([
      [...names('F', 1, 6), ...names('A', 1, 3)],
      [...names('A', 4, 5), 'M1', ...names('B', 1, 3)],
    ]);
  });

  test('the same chain with room for the whole group does not split', () => {
    expect(pagesOf(singles('F', 3) + chainOfThree())).toEqual([
      [...names('F', 1, 3), ...names('A', 1, 5), 'M1', ...names('B', 1, 3)],
    ]);
  });

  test('the paragraph nearest to the overflow that may split gives the lines', () => {
    const body = singles('F', 1) + para('A', 5, KEEP) + para('G', 5, KEEP) + para('M', 1, KEEP);
    expect(pagesOf(body + para('B', 3))).toEqual([
      ['F1', ...names('A', 1, 5), ...names('G', 1, 3)],
      [...names('G', 4, 5), 'M1', ...names('B', 1, 3)],
    ]);
  });

  test('a paragraph with keepLines moves whole, and the paragraph above it gives the lines', () => {
    const body =
      singles('F', 1) + para('A', 5, KEEP) + para('G', 5, KEEP + KEEP_LINES) + para('M', 1, KEEP);
    expect(pagesOf(body + para('B', 3))).toEqual([
      ['F1', ...names('A', 1, 3)],
      [...names('A', 4, 5), ...names('G', 1, 5), 'M1', ...names('B', 1, 3)],
    ]);
  });

  test('a three-line paragraph cannot split under widow control, so the chain moves whole', () => {
    const body = singles('F', 8) + para('A', 3, KEEP) + para('M', 1, KEEP) + para('B', 3);
    expect(pagesOf(body)).toEqual([
      names('F', 1, 8),
      [...names('A', 1, 3), 'M1', ...names('B', 1, 3)],
    ]);
  });

  test('without widow control the paragraph gives one line', () => {
    expect(pagesOf(singles('F', 6) + chainOfThree(KEEP + NO_WIDOW))).toEqual([
      [...names('F', 1, 6), ...names('A', 1, 4)],
      ['A5', 'M1', ...names('B', 1, 3)],
    ]);
  });

  test('a one-line paragraph above the paragraph that splits stays on its page', () => {
    const body = singles('F', 5) + para('H', 1, KEEP) + chainOfThree();
    expect(pagesOf(body)).toEqual([
      [...names('F', 1, 5), 'H1', ...names('A', 1, 3)],
      [...names('A', 4, 5), 'M1', ...names('B', 1, 3)],
    ]);
  });

  test('a table that cannot open after the chain takes the same two lines', () => {
    const table =
      '<w:tbl><w:tblPr><w:tblW w:w="2000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>' +
      `<w:tr><w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${para('R', 1)}</w:tc></w:tr></w:tbl>`;
    const body = singles('F', 6) + para('A', 5, KEEP) + para('M', 1, KEEP) + table + para('T', 1);
    expect(pagesOf(body).slice(0, 2)).toEqual([
      [...names('F', 1, 6), ...names('A', 1, 3)],
      [...names('A', 4, 5), 'M1', 'T1'],
    ]);
  });
});

describe('mode 15: a chain that starts the page', () => {
  test('a paragraph that may split still gives its last lines', () => {
    expect(pagesOf(singles('K', 6, KEEP) + chainOfThree())).toEqual([
      [...names('K', 1, 6), ...names('A', 1, 3)],
      [...names('A', 4, 5), 'M1', ...names('B', 1, 3)],
    ]);
  });

  test('the first paragraph of the page gives its last lines and keeps the rest', () => {
    const body = para('A', 5, KEEP) + singles('M', 7, KEEP) + para('B', 3);
    expect(pagesOf(body)).toEqual([
      names('A', 1, 3),
      [...names('A', 4, 5), ...names('M', 1, 7), ...names('B', 1, 3)],
    ]);
  });

  test('when no paragraph may split, every paragraph stays and the keep is dropped', () => {
    expect(pagesOf(singles('K', 12, KEEP) + para('B', 3))).toEqual([
      names('K', 1, 12),
      names('B', 1, 3),
    ]);
    const twoLines = singles('K', 9, KEEP) + para('A', 2, KEEP) + para('M', 1, KEEP);
    expect(pagesOf(twoLines + para('B', 3))).toEqual([
      [...names('K', 1, 9), ...names('A', 1, 2), 'M1'],
      names('B', 1, 3),
    ]);
  });
});

describe('the part of a paragraph that continues at the top of a page', () => {
  test('four lines give two when the chain after them cannot stay', () => {
    // A splits naturally 3 + 4. On page 2, A4 to A7 and seven M leave one line: B cannot open.
    const body = singles('F', 9) + para('A', 7, KEEP) + singles('M', 7, KEEP) + para('B', 3);
    expect(pagesOf(body)).toEqual([
      [...names('F', 1, 9), ...names('A', 1, 3)],
      names('A', 4, 5),
      [...names('A', 6, 7), ...names('M', 1, 7), ...names('B', 1, 3)],
    ]);
  });

  test('three lines cannot give two under widow control, so they stay', () => {
    const body = singles('F', 9) + para('A', 6, KEEP) + singles('M', 8, KEEP) + para('B', 3);
    expect(pagesOf(body)).toEqual([
      [...names('F', 1, 9), ...names('A', 1, 3)],
      [...names('A', 4, 6), ...names('M', 1, 8)],
      names('B', 1, 3),
    ]);
  });

  test('without widow control three lines give one', () => {
    const body =
      singles('F', 9) + para('A', 6, KEEP + NO_WIDOW) + singles('M', 8, KEEP) + para('B', 3);
    expect(pagesOf(body)).toEqual([
      [...names('F', 1, 9), ...names('A', 1, 3)],
      names('A', 4, 5),
      ['A6', ...names('M', 1, 8), ...names('B', 1, 3)],
    ]);
  });
});

describe('a paragraph that continues after a page with a wrapping frame', () => {
  // The frame wraps text on page 1, so the rest of A is broken again on the next page.
  const FRAME = '<w:framePr w:w="2000" w:x="400" w:y="600" w:wrap="around"/>';
  const above = (fillers: number) => singles('F', fillers) + para('R', 1, FRAME) + para('P', 1);

  test('the continued part gives two lines, as on a page without a frame', () => {
    const chain = para('A', 7, KEEP) + singles('M', 7, KEEP) + para('B', 3);
    const expected = [
      names('A', 4, 5),
      [...names('A', 6, 7), ...names('M', 1, 7), ...names('B', 1, 3)],
    ];
    expect(pagesOf(above(8) + chain).slice(1)).toEqual(expected);
    expect(pagesOf(singles('F', 8) + para('P', 1) + chain).slice(1)).toEqual(expected);
  });

  test('a three-line part on a later page stays whole with the chain after it', () => {
    // A places 4 + 12 + 3 lines. Its last part cannot give two lines under widow control.
    const body = above(7) + para('A', 19, KEEP) + singles('M', 8, KEEP) + para('B', 3);
    expect(pagesOf(body).slice(2)).toEqual([
      [...names('A', 17, 19), ...names('M', 1, 8)],
      names('B', 1, 3),
    ]);
  });
});

describe('a section with columns', () => {
  const COLUMNS = '<w:sectPr><w:cols w:num="2" w:space="200"/></w:sectPr>';
  /** The line texts of each column of each page, by the left edge of the column. */
  const columnsOf = (body: string, mode: number) =>
    lay(load(body + COLUMNS), mode).pages.map((page) => {
      const columns = new Map<number, string[]>();
      for (const fragment of page.fragments) {
        if (fragment.kind !== 'paragraph') continue;
        const column = columns.get(fragment.box.x) ?? [];
        for (const line of fragment.lines)
          column.push(
            line.spans
              .map((span) => span.text)
              .join('')
              .trim()
          );
        columns.set(fragment.box.x, column);
      }
      return [...columns.values()];
    });

  test('a chain that fits a column gives its lines to the next column', () => {
    expect(columnsOf(singles('K', 6, KEEP) + chainOfThree(), 15)).toEqual([
      [
        [...names('K', 1, 6), ...names('A', 1, 3)],
        [...names('A', 4, 5), 'M1', ...names('B', 1, 3)],
      ],
    ]);
  });

  for (const mode of [14, 15]) {
    test(`mode ${mode}: a chain taller than a column is not moved and gives no lines`, () => {
      // Where such a chain goes between columns and pages is not modeled: it flows in place.
      const body = singles('F', 4) + para('A', 5, KEEP) + singles('M', 30, KEEP) + para('B', 3);
      const pages = columnsOf(body, mode);
      expect(pages[0]![0]).toEqual([...names('F', 1, 4), ...names('A', 1, 5), ...names('M', 1, 3)]);
      expect(pages[0]![1]).toEqual(names('M', 4, 15));
    });
  }
});

describe('the rule for a chain taller than a column, as pure functions', () => {
  const block = (keepNext: boolean) => ({
    kind: 'paragraph',
    spacing: { before: 0, after: 0 },
    keeps: { keepNext, keepLines: false, widowControl: true },
  });
  const heights = (count: number) => Array.from({ length: count }, () => ({ height: 14 }));
  // A five-line kept paragraph, fourteen kept one-line paragraphs, and a three-line end.
  const blocks = [block(true), ...Array.from({ length: 14 }, () => block(true)), block(false)];
  const lines = [heights(5), ...Array.from({ length: 14 }, () => heights(1)), heights(3)];
  const look = { blocks, start: 0, carry: 0, linesFor: (at: number) => lines[at]! };
  // The head sits on line 5 of a 12-line page: 8 lines of room.
  const at = { cursorY: 14 * 4, contentHeight: 14 * 12, lead: 0, pricedLead: 0, topExtent: 0 };

  test('in one column the head moves in mode 14 and stays to split in mode 15', () => {
    expect(keepNextGroupNeed(look, { ...at, compatibilityMode: 14 })).toBeGreaterThan(14 * 8);
    expect(keepNextGroupNeed(look, { ...at, compatibilityMode: 15 })).toBeNull();
    expect(keepNextTailLines({ ...look, headLead: 0 }, 14 * 8, 14 * 12, 15)).toBe(2);
  });

  test('with columns the head reserves nothing and no paragraph gives lines', () => {
    const columns = { ...look, multiColumn: true };
    expect(keepNextGroupNeed(columns, { ...at, compatibilityMode: 14 })).toBeNull();
    expect(keepNextGroupNeed(columns, { ...at, compatibilityMode: 15 })).toBeNull();
    expect(keepNextTailLines({ ...columns, headLead: 0 }, 14 * 8, 14 * 12, 15)).toBe(0);
  });

  test('with columns a chain that a table opening makes taller than a column still moves', () => {
    // Five lines, six one-line paragraphs, and a table that opens with two rows: 13 lines.
    // Table placement then releases the keep.
    const atTable = {
      ...look,
      blocks: [...blocks.slice(0, 7), { kind: 'table' }],
      tableOpening: () => ({ height: 14 * 2 }),
      multiColumn: true,
    };
    for (const mode of [14, 15])
      expect(keepNextGroupNeed(atTable, { ...at, compatibilityMode: mode })).toBe(14 * 13);
  });

  test('after a frame paragraph the head reserves nothing in mode 14, and mode 15 is unchanged', () => {
    const framed = {
      ...look,
      blocks: [{ kind: 'paragraph', frame: {} }, ...blocks],
      start: 1,
      linesFor: (index: number) => (index === 0 ? heights(1) : lines[index - 1]!),
    };
    expect(keepNextGroupNeed(framed, { ...at, compatibilityMode: 14 })).toBeNull();
    expect(keepNextGroupNeed(framed, { ...at, compatibilityMode: 15 })).toBeNull();
    expect(keepNextTailLines({ ...framed, headLead: 0 }, 14 * 8, 14 * 12, 15)).toBe(2);
  });

  test('after an out-of-flow block, mode 15 still moves a chain with no paragraph that may split', () => {
    const fixed = blocks.map((member) => ({
      ...member,
      keeps: { ...member.keeps, keepLines: true },
    }));
    const linesFor = (index: number) => (index === 0 ? heights(1) : lines[index - 1]!);
    const frame = {
      ...look,
      blocks: [{ kind: 'paragraph', frame: {} }, ...fixed],
      start: 1,
      linesFor,
    };
    const table = {
      ...frame,
      blocks: [{ kind: 'table' }, ...fixed],
      outOfFlow: (index: number) => index === 0,
    };
    for (const after of [frame, table]) {
      expect(keepNextGroupNeed(after, { ...at, compatibilityMode: 15 })).toBeGreaterThan(14 * 8);
      expect(keepNextGroupNeed(after, { ...at, compatibilityMode: 14 })).toBeNull();
    }
  });

  test('when a member anchors a floating object, the head reserves nothing and no paragraph gives lines', () => {
    const anchored = { ...look, anchorsFloat: (index: number) => index === 3 };
    expect(keepNextGroupNeed(anchored, { ...at, compatibilityMode: 14 })).toBeNull();
    expect(keepNextGroupNeed(anchored, { ...at, compatibilityMode: 15 })).toBeNull();
    expect(keepNextTailLines({ ...anchored, headLead: 0 }, 14 * 8, 14 * 12, 15)).toBe(0);
    // A paragraph after the end of the chain does not count.
    const after = {
      ...look,
      blocks: [...blocks, block(false)],
      linesFor: (index: number) => lines[index] ?? heights(1),
      anchorsFloat: (index: number) => index === blocks.length,
    };
    expect(keepNextTailLines({ ...after, headLead: 0 }, 14 * 8, 14 * 12, 15)).toBe(2);
  });

  test('with columns, the space before the head does not count against an empty column', () => {
    // Space before of one line, a five-line head, four one-line paragraphs, and the
    // three-line end: twelve lines fill an empty column once the space before drops.
    const spaced = [
      { ...blocks[0]!, spacing: { before: 14, after: 0 } },
      ...blocks.slice(1, 5),
      blocks[15]!,
    ];
    const columns = {
      blocks: spaced,
      start: 0,
      carry: 0,
      linesFor: (index: number) => [...lines.slice(0, 5), lines[15]!][index]!,
      multiColumn: true,
    };
    const lead = { ...at, lead: 14, pricedLead: 14, compatibilityMode: 14 };
    expect(keepNextGroupNeed(columns, lead)).toBe(14 * 13);
  });

  test('with columns, a chain that cannot be priced on an empty column reserves nothing', () => {
    // A seven-line head, a four-line paragraph that splits here but fits whole on an empty
    // column, and a table that cannot be priced.
    const unpriced = {
      blocks: [block(true), block(true), { kind: 'table' }],
      start: 0,
      carry: 0,
      linesFor: (index: number) => [heights(7), heights(4)][index] ?? [],
      tableOpening: () => null,
      multiColumn: true,
    };
    expect(keepNextGroupNeed(unpriced, { ...at, compatibilityMode: 14 })).toBeNull();
  });

  test('the reserve of a head never lowers the reserve the caller already holds', () => {
    // Three one-line paragraphs at the top of a page need three lines.
    const chains = keepNextChains(
      { blocks: blocks.slice(13), linesFor: (index: number) => [...lines.slice(13)][index]! },
      15
    );
    const top = { ...at, cursorY: 0 };
    expect(chains.need(0, 0, top)).toBe(14 * 5);
    expect(chains.reserve(14 * 9, 0, 0, top)).toBe(14 * 9);
    expect(chains.reserve(0, 0, 0, top)).toBe(14 * 5);
  });

  test('with columns a chain that fits an empty column follows the common rule', () => {
    // Five lines, three one-line paragraphs, and the three-line end: 11 lines.
    const short = {
      blocks: [...blocks.slice(0, 4), blocks[15]!],
      start: 0,
      carry: 0,
      linesFor: (index: number) => [...lines.slice(0, 4), lines[15]!][index]!,
      multiColumn: true,
    };
    expect(keepNextGroupNeed(short, { ...at, compatibilityMode: 14 })).toBe(14 * 11);
    expect(keepNextGroupNeed(short, { ...at, compatibilityMode: 15 })).toBeNull();
    expect(keepNextTailLines({ ...short, headLead: 0 }, 14 * 8, 14 * 12, 15)).toBe(2);
  });
});

describe('a chain taller than a page', () => {
  const tall = singles('F', 4) + singles('M', 20, KEEP) + para('B', 3);

  for (const mode of [14, 15]) {
    test(`mode ${mode}: a chain that cannot split leaves the content above it, then flows`, () => {
      expect(pagesOf(tall, mode)).toEqual([
        names('F', 1, 4),
        names('M', 1, 12),
        [...names('M', 13, 20), ...names('B', 1, 3)],
      ]);
    });
  }

  test('mode 15: a paragraph that may split gives its lines, whatever follows', () => {
    const body = singles('F', 4) + para('A', 5, KEEP) + singles('M', 20, KEEP) + para('B', 3);
    expect(pagesOf(body)).toEqual([
      [...names('F', 1, 4), ...names('A', 1, 3)],
      [...names('A', 4, 5), ...names('M', 1, 10)],
      names('M', 11, 20),
      names('B', 1, 3),
    ]);
  });

  test('a chain before a keepLines paragraph taller than a page moves, then that paragraph', () => {
    const body = singles('F', 4) + singles('M', 3, KEEP) + para('B', 14, KEEP_LINES);
    expect(pagesOf(body)).toEqual([
      names('F', 1, 4),
      names('M', 1, 3),
      names('B', 1, 12),
      names('B', 13, 14),
    ]);
  });
});

describe('modes before 15 never give lines', () => {
  for (const mode of [12, 14]) {
    test(`mode ${mode}: the chain of three moves whole from its head`, () => {
      expect(pagesOf(singles('F', 6) + chainOfThree(), mode)).toEqual([
        names('F', 1, 6),
        [...names('A', 1, 5), 'M1', ...names('B', 1, 3)],
      ]);
    });

    test(`mode ${mode}: a chain that starts the page stays`, () => {
      expect(pagesOf(singles('K', 6, KEEP) + chainOfThree(), mode)).toEqual([
        [...names('K', 1, 6), ...names('A', 1, 5), 'M1'],
        names('B', 1, 3),
      ]);
    });
  }
});

describe('controls: paragraphs outside the chain do not move', () => {
  test('a paragraph that does not keep is not part of the chain below it', () => {
    // O is not kept: it stays whole, and the chain of M moves from its head.
    const body = singles('F', 5) + para('O', 5) + singles('M', 2, KEEP) + para('B', 3);
    expect(pagesOf(body)).toEqual([
      [...names('F', 1, 5), ...names('O', 1, 5)],
      [...names('M', 1, 2), ...names('B', 1, 3)],
    ]);
  });

  test('a successor with a page break before ends the chain, so nothing splits', () => {
    const body =
      singles('F', 6) +
      para('A', 5, KEEP) +
      para('M', 1, KEEP) +
      para('B', 3, '<w:pageBreakBefore/>');
    expect(pagesOf(body)).toEqual([
      [...names('F', 1, 6), ...names('A', 1, 5), 'M1'],
      names('B', 1, 3),
    ]);
  });

  test('a successor that opens with two lines keeps the chain on the page', () => {
    const body = singles('F', 4) + para('A', 5, KEEP) + para('M', 1, KEEP) + para('B', 6);
    expect(pagesOf(body)).toEqual([
      [...names('F', 1, 4), ...names('A', 1, 5), 'M1', ...names('B', 1, 2)],
      names('B', 3, 6),
    ]);
  });
});

describe('editing inside a chain', () => {
  /** Body paragraph ids, in order. */
  const paragraphIds = (part: OoxmlPart) => {
    const body = part.root.children.find((child) => child.kind === 'body');
    if (body?.kind !== 'body') throw new Error('The fixture has no body.');
    return body.children.flatMap((child) => (child.kind === 'paragraph' ? [child.id] : []));
  };

  /** A kept paragraph of wrapping words, `chars` characters long: 51 characters fill a line. */
  const words = (chars: number) => {
    const text = 'six '.repeat(Math.ceil(chars / 4)).slice(0, chars);
    return `<w:p><w:pPr>${KEEP}${SPACING}</w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  };

  for (const mode of [14, 15]) {
    test(`mode ${mode}: each incremental pass equals a full layout`, () => {
      // F 1-5, A 6-10, W 11, M 12: B cannot open. W is the member the edits change.
      const store = new TreeDocumentStore(
        load(
          singles('F', 5) +
            para('A', 5, KEEP) +
            words(40) +
            para('M', 1, KEEP) +
            para('B', 3) +
            singles('T', 14)
        )
      );
      const session = createLayoutSession();
      const extra = { measurer, geometry: GEOMETRY, compatibilityMode: mode };
      let revision = 1;
      const seen = new Set<string>();
      const check = () => {
        const retained = layoutSemanticDocument(store.part, revision, { ...extra, session });
        const cold = layoutSemanticDocument(structuredClone(store.part), revision, extra);
        expect(pageLines(retained.pages)).toEqual(pageLines(cold.pages));
        seen.add(JSON.stringify(pageLines(retained.pages).slice(0, 2)));
      };
      check();
      const wordsId = paragraphIds(store.part)[6]!;
      const grow = 'six '.repeat(13);
      const edits = [
        // W grows to 2, 3, 4 and 5 lines, then shrinks back.
        ...Array.from({ length: 4 }, () => ({
          op: 'insertText' as const,
          paragraphId: wordsId,
          offset: 0,
          text: grow,
        })),
        ...Array.from({ length: 4 }, () => ({
          op: 'deleteText' as const,
          paragraphId: wordsId,
          start: 0,
          end: grow.length,
        })),
        // W splits into two members, and joins again.
        { op: 'splitParagraph' as const, paragraphId: wordsId, offset: 20 },
      ];
      for (const edit of edits) {
        expect(store.transact((tx) => tx.apply(edit)).ok).toBe(true);
        revision += 1;
        check();
      }
      const ids = paragraphIds(store.part);
      const joined = store.transact((tx) =>
        tx.apply({ op: 'joinParagraphs', firstId: ids[6]!, secondId: ids[7]! })
      );
      expect(joined.ok).toBe(true);
      revision += 1;
      check();
      // The edits moved the page break between several places.
      expect(seen.size).toBeGreaterThan(2);
    });
  }

  for (const mode of [12, 14]) {
    test(`mode ${mode}: after a frame before the head, an incremental pass equals a full layout`, () => {
      // The frame wraps the lines beside it. The lookahead measures W at the cursor of A,
      // so W has more lines when the frame is on page 1 than when it moved with A.
      const FRAME = '<w:framePr w:w="2000" w:x="400" w:y="600"/>';
      const store = new TreeDocumentStore(
        load(
          singles('P', 2) +
            para('R', 2, FRAME) +
            para('A', 6, KEEP) +
            para('M', 1, KEEP) +
            words(600) +
            para('C', 3, KEEP) +
            para('T', 1)
        )
      );
      const session = createLayoutSession();
      const extra = { measurer, geometry: GEOMETRY, compatibilityMode: mode };
      layoutSemanticDocument(store.part, 1, { ...extra, session });
      const wordsId = paragraphIds(store.part)[5]!;
      const shrink = store.transact((tx) =>
        tx.apply({ op: 'deleteText', paragraphId: wordsId, start: 0, end: 600 - 152 })
      );
      expect(shrink.ok).toBe(true);
      const retained = layoutSemanticDocument(store.part, 2, { ...extra, session });
      const cold = layoutSemanticDocument(structuredClone(store.part), 2, extra);
      expect(pageLines(retained.pages)).toEqual(pageLines(cold.pages));
    });
  }

  test('the caret follows the lines that a split paragraph gives to the next page', () => {
    const part = load(singles('F', 6) + chainOfThree());
    const layout = lay(part);
    const a = paragraphIds(part)[6]!;
    // Each line of A holds two characters and a break: line n starts at offset 3 * (n - 1).
    const third = caretAt(layout, { paragraphId: a, offset: 6 }, measurer);
    const fourth = caretAt(layout, { paragraphId: a, offset: 9 }, measurer);
    const end = caretAt(layout, { paragraphId: a, offset: 14 }, measurer);
    expect(third?.pageIndex).toBe(0);
    expect(fourth?.pageIndex).toBe(1);
    expect(end?.pageIndex).toBe(1);
    const firstLineOfPage = layout.pages[1]!.fragments[0]!;
    expect(firstLineOfPage.kind === 'paragraph' && firstLineOfPage.paragraphId).toBe(a);
    // A4 is the first line of page 2, and A5 is one 14pt line below it.
    expect(fourth!.y - firstLineOfPage.box.y).toBeLessThan(14);
    expect(end!.y - fourth!.y).toBeCloseTo(14, 6);
  });
});
