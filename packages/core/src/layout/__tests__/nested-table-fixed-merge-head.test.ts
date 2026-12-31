// A nested table merges text down from an exact row (`w:trHeight`, `CT_Height`, ECMA-376 Part 1
// §17.4.80; `w:vMerge`, `CT_VMerge`, §17.4.84). The exact row keeps its height, so the text grows
// the last row of the merge. The row around the nested table must be measured with that growth,
// or it is placed on a page that cannot hold it and the document does not open.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { applyTreeOp } from '../../store/store/tree-ops.ts';
import { createLayoutSession, layoutSemanticDocument } from '../index.ts';
import type { BlockFragmentRecord, SemanticLayout } from '../semantic-records.ts';
import { MAX_TABLE_NESTING } from '../semantic-table.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const LINES_PER_PAGE = 6;
/** Six 10pt lines on a page, and no cell margins: every height is a count of lines. */
const options = {
  geometry: { width: 120, height: 60, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
  measurer: {
    measure: (text: string) => text.length * 4,
    lineMetrics: () => ({ height: 10, baseline: 8 }),
  },
};

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const lines = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => p(`${prefix}${index}`)).join('');
const names = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${prefix}${index}`);
const head = (content: string) => `<w:tcPr><w:vMerge w:val="restart"/></w:tcPr>${content}`;
const covered = '<w:tcPr><w:vMerge/></w:tcPr><w:p/>';
type Rule = 'exact' | 'atLeast' | 'auto';
/** One row, one line tall by its rule. */
const row = (rule: Rule, ...cells: string[]) =>
  `<w:tr><w:trPr><w:trHeight w:val="200" w:hRule="${rule}"/></w:trPr>${cells.map((cell) => `<w:tc>${cell}</w:tc>`).join('')}</w:tr>`;
const table = (columns: number, ...rows: string[]) =>
  `<w:tbl><w:tblPr><w:tblW w:w="${columns * 600}" w:type="dxa"/><w:tblCellMar>${['top', 'bottom', 'left', 'right'].map((side) => `<w:${side} w:w="0" w:type="dxa"/>`).join('')}</w:tblCellMar></w:tblPr>` +
  `<w:tblGrid>${'<w:gridCol w:w="600"/>'.repeat(columns)}</w:tblGrid>${rows.join('')}</w:tbl>`;

function load(body: string) {
  const xml = `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`;
  const result = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}
/** `above` lines of body text, then `inner` inside the one cell of an outer table. */
const nestedBelow = (above: number, inner: string) =>
  load(lines('b', above) + table(1, row('auto', inner)) + p('after'));
const layoutOf = (part: ReturnType<typeof load>) => layoutSemanticDocument(part, 0, options);

/** The text of each page that is inside its cell or merged cell, in reading order. */
function visibleText(layout: SemanticLayout): string[][] {
  return layout.pages.map((page) => {
    const out: string[] = [];
    const walk = (blocks: readonly BlockFragmentRecord[], bottom: number): void => {
      for (const block of blocks) {
        if (block.kind === 'table') {
          for (const placed of block.rows)
            for (const cell of placed.cells)
              walk(cell.blocks, Math.min(bottom, cell.box.y + cell.box.height));
          continue;
        }
        for (const line of block.lines) {
          const text = line.spans.map((span) => span.text).join('');
          if (text && line.box.y + line.box.height <= bottom + 0.001) out.push(text);
        }
      }
    };
    walk(page.fragments, options.geometry.height);
    return out;
  });
}

const merged = (count: number, first: Rule = 'exact', last: Rule = 'auto') =>
  table(1, row(first, head(lines('m', count))), row(last, covered));

describe('text merged down from an exact row of a nested table', () => {
  test('continues on the next page when the rest of this page cannot hold it', () => {
    expect(visibleText(layoutOf(nestedBelow(3, merged(4))))).toEqual([
      [...names('b', 3), 'm0', 'm1', 'm2'],
      ['m3', 'after'],
    ]);
  });

  test('stays on the page when it fits exactly', () => {
    expect(visibleText(layoutOf(nestedBelow(2, merged(4))))).toEqual([
      [...names('b', 2), ...names('m', 4)],
      ['after'],
    ]);
  });

  test('continues on the next page when it is taller than a page', () => {
    const count = LINES_PER_PAGE + 3;
    for (const above of [0, 2]) {
      const pages = visibleText(layoutOf(nestedBelow(above, merged(count))));
      expect(pages.flat()).toEqual([...names('b', above), ...names('m', count), 'after']);
    }
  });

  test('continues on the next page beside a cell as tall as the text', () => {
    const count = LINES_PER_PAGE + 3;
    const inner = table(
      2,
      row('exact', head(lines('m', count)), lines('x', count)),
      row('auto', covered, p('y'))
    );
    const pages = visibleText(layoutOf(nestedBelow(0, inner)));
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.flat()).toEqual(expect.arrayContaining(names('m', count)));
  });

  test('continues on the next page beside a shorter merge that fits', () => {
    const count = LINES_PER_PAGE + 3;
    const inner = table(
      2,
      row('exact', head(lines('m', count)), head(lines('n', 2))),
      row('auto', covered, covered),
      row('auto', covered, p('y'))
    );
    const pages = visibleText(layoutOf(nestedBelow(0, inner)));
    expect(pages.flat()).toEqual(expect.arrayContaining([...names('m', count), 'n1', 'y']));
  });

  test('starts on the page beside a cell taller than the text', () => {
    const tall: Record<string, string> = {
      text: lines('x', 5),
      'nested table': merged(LINES_PER_PAGE + 3) + '<w:p/>',
    };
    for (const [kind, beside] of Object.entries(tall)) {
      const inner = table(
        2,
        row('exact', head(lines('n', 2)), beside),
        row('exact', covered, p('y'))
      );
      const pages = visibleText(layoutOf(nestedBelow(LINES_PER_PAGE - 1, inner)));
      // The fixed row fits, so it stays. Its merged text goes on in the row after the break.
      const above = names('b', LINES_PER_PAGE - 1);
      expect([kind, pages[0]!.slice(0, above.length)]).toEqual([kind, above]);
      expect([kind, pages[0]]).toEqual([kind, expect.arrayContaining(['n0'])]);
      expect([kind, pages[1]]).toEqual([kind, expect.arrayContaining(['n1', 'y'])]);
    }
  });

  test('keeps the rows on the page when the text ends above the page break', () => {
    const spaced = (text: string) =>
      p(text).replace('<w:p>', '<w:p><w:pPr><w:spacing w:after="100"/></w:pPr>');
    // Two lines, and one line whose space after ends below its row. Both end in the second row.
    for (const [text, shown] of [
      [lines('m', 2), names('m', 2)],
      [spaced('m0'), ['m0']],
    ] as const)
      for (const last of ['auto', 'exact'] as const) {
        const rows = Array.from({ length: LINES_PER_PAGE + 1 }, (_, index) =>
          row(
            index === LINES_PER_PAGE ? last : 'exact',
            index ? covered : head(text),
            p(`y${index}`)
          )
        );
        const beside = names('y', LINES_PER_PAGE + 1);
        const [first, second] = visibleText(layoutOf(nestedBelow(3, table(2, ...rows))));
        expect(first!.toSorted()).toEqual([...names('b', 3), ...shown, ...beside.slice(0, 3)]);
        expect(second).toEqual([...beside.slice(3), 'after']);
      }
  });

  test('counts the cell spacing between the rows the text runs through', () => {
    // Where the merge opens the page, the spacing leaves no room for its last row. A text that
    // needs that row must not count on it.
    for (let above = 0; above < LINES_PER_PAGE; above += 1)
      for (let height = 1; height < LINES_PER_PAGE; height += 1) {
        const inner = table(
          2,
          row('auto', p('x0'), p('x1')),
          row('exact', head(lines('m', height)), p('y0')),
          ...Array.from({ length: 4 }, (_, index) => row('auto', covered, p(`y${index + 1}`)))
        ).replace('<w:tblCellMar>', '<w:tblCellSpacing w:w="30" w:type="dxa"/><w:tblCellMar>');
        const seen = visibleText(layoutOf(nestedBelow(above, inner))).flat();
        expect(names('m', height).filter((line) => !seen.includes(line))).toEqual([]);
      }
  });

  test('moves an exact row that is taller than its text and does not fit', () => {
    // The text fits below the lines above, but the exact row around it does not.
    const inner = table(
      2,
      row('exact', head(lines('m', 3)), p('y0')).replace('w:val="200"', 'w:val="800"'),
      row('auto', covered, lines('z', 3)).replace('<w:trPr>', '<w:trPr><w:cantSplit/>')
    );
    for (let above = 0; above < LINES_PER_PAGE; above += 1) {
      const seen = visibleText(layoutOf(nestedBelow(above, inner))).flat();
      expect(names('m', 3).filter((line) => !seen.includes(line))).toEqual([]);
    }
  });

  test('stays in a merged cell that ends on this page', () => {
    const inner = table(
      2,
      row('exact', lines('x', 5), head(lines('m', 5))),
      row('auto', p('y'), covered)
    );
    const outer = table(1, row('exact', head(inner + '<w:p/>')), row('auto', covered));
    const part = load(lines('b', LINES_PER_PAGE - 2) + outer + p('after'));
    expect(visibleText(layoutOf(part))[0]).toEqual(expect.arrayContaining(['x0', 'm0']));
  });

  test('is measured for merges that end in different rows', () => {
    // m grows row 1 and n grows row 2. In each case one of them alone makes the table too tall.
    for (const [m, n, above] of [
      [4, 2, 2],
      [2, 6, 1],
    ] as const) {
      const inner = table(
        2,
        row('exact', head(lines('m', m)), head(lines('n', n))),
        row('auto', covered, covered),
        row('auto', p('y'), covered)
      );
      const pages = visibleText(layoutOf(nestedBelow(above, inner)));
      expect(pages[0]).toEqual(names('b', above));
      expect(pages[1]).toEqual(expect.arrayContaining([...names('m', m), ...names('n', n), 'y']));
    }
  });

  test('is measured for the taller of two merges that end in the same row', () => {
    for (const [m, n] of [
      [4, 2],
      [2, 4],
    ] as const) {
      const inner = table(
        2,
        row('exact', head(lines('m', m)), head(lines('n', n))),
        row('auto', covered, covered)
      );
      const pages = visibleText(layoutOf(nestedBelow(3, inner)));
      expect(pages).toEqual([
        [...names('b', 3), ...names('m', Math.min(m, 3)), ...names('n', Math.min(n, 3))],
        [m > n ? 'm3' : 'n3', 'after'],
      ]);
    }
  });

  test('is measured for a merge two tables deep', () => {
    const inner = table(1, row('auto', merged(4) + p('end')));
    expect(visibleText(layoutOf(nestedBelow(3, inner)))).toEqual([
      [...names('b', 3), 'm0', 'm1', 'm2'],
      ['m3', 'end', 'after'],
    ]);
  });

  test('stays clipped when the last row of the merge is exact too', () => {
    const pages = visibleText(layoutOf(nestedBelow(3, merged(4, 'exact', 'exact'))));
    expect(pages).toEqual([[...names('b', 3), 'm0', 'm1', 'after']]);
  });

  test('gives the same pages after an edit as a fresh layout', () => {
    const part = nestedBelow(3, merged(3));
    const session = createLayoutSession();
    layoutSemanticDocument(part, 0, { ...options, session });
    const split = applyTreeOp(part, {
      op: 'splitParagraph',
      paragraphId: paragraphIdOf(layoutOf(part), 'm2'),
      offset: 1,
    });
    if (!split.ok) throw new Error(split.reason);
    const warm = layoutSemanticDocument(split.part, 1, { ...options, session });
    expect(warm.pages).toHaveLength(2);
    expect(warm.pages).toEqual(layoutOf(split.part).pages);
  });

  // Planning or laying out the text twice at each level multiplies the work through the nest.
  test('adds up its cost through the deepest nesting', () => {
    const nest = (depth: number): string =>
      table(
        1,
        row('exact', head((depth > 1 ? nest(depth - 1) : '') + lines('m', 2))),
        row('auto', covered)
      );
    const part = load(nest(MAX_TABLE_NESTING));
    const started = Bun.nanoseconds();
    const layout = layoutSemanticDocument(part, 0, { measurer: options.measurer });
    expect(layout.pages.length).toBeGreaterThan(0);
    expect((Bun.nanoseconds() - started) / 1e6).toBeLessThan(1_500);
  });
});

function paragraphIdOf(layout: SemanticLayout, text: string): string {
  let found: string | undefined;
  const walk = (blocks: readonly BlockFragmentRecord[]): void => {
    for (const block of blocks) {
      if (block.kind === 'table')
        for (const r of block.rows) for (const c of r.cells) walk(c.blocks);
      else if (block.lines.some((line) => line.spans.map((s) => s.text).join('') === text))
        found = block.paragraphId;
    }
  };
  for (const page of layout.pages) walk(page.fragments);
  if (!found) throw new Error(`no paragraph reads ${text}`);
  return found;
}
