// A page break cuts a vertical merge (`w:vMerge`, `CT_VMerge`, ECMA-376 Part 1 §17.4.84). The
// merged text stays beside the rows of the merge and continues beside the next rows, in a body
// table and in a table inside a cell (`w:tc`, `CT_Tc`, §17.4.65) alike. Only the last row grows
// for text taller than the rows; an `exact` last row (`ST_HeightRule`, §17.18.37) clips it.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { createLayoutSession, layoutSemanticDocument } from '../index.ts';
import type {
  BlockFragmentRecord,
  SemanticLayout,
  TableFragmentRecord,
} from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
/** Six 10pt lines on a page, and no cell margins: every height is a count of lines. */
const options = {
  geometry: { width: 120, height: 60, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
  measurer: {
    measure: (text: string) => text.length * 4,
    lineMetrics: () => ({ height: 10, baseline: 8 }),
  },
};

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const names = (prefix: string, from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => `${prefix}${from + index}`);
const lines = (prefix: string, count: number) => names(prefix, 0, count).map(p).join('');
const head = (content: string) => `<w:tcPr><w:vMerge w:val="restart"/></w:tcPr>${content}`;
const covered = '<w:tcPr><w:vMerge/></w:tcPr><w:p/>';
const row = (properties: string, ...cells: string[]) =>
  `<w:tr><w:trPr>${properties}</w:trPr>${cells.map((cell) => `<w:tc>${cell}</w:tc>`).join('')}</w:tr>`;
const auto = (...cells: string[]) => row('', ...cells);
const height = (count: number, rule = 'exact') =>
  `<w:trHeight w:val="${count * 200}" w:hRule="${rule}"/>`;
const table = (columns: number, ...rows: string[]) =>
  `<w:tbl><w:tblPr><w:tblW w:w="${columns * 600}" w:type="dxa"/><w:tblCellMar>${['top', 'bottom', 'left', 'right'].map((side) => `<w:${side} w:w="0" w:type="dxa"/>`).join('')}</w:tblCellMar></w:tblPr>` +
  `<w:tblGrid>${'<w:gridCol w:w="600"/>'.repeat(columns)}</w:tblGrid>${rows.join('')}</w:tbl>`;

function load(body: string) {
  const xml = `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`;
  const result = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

/** Lays out twice with one session: a saved merge that changed would change the second pass. */
function layoutOf(body: string, compatibilityMode?: number): SemanticLayout {
  const part = load(body);
  const settings = compatibilityMode === undefined ? options : { ...options, compatibilityMode };
  const fresh = layoutSemanticDocument(part, 0, settings);
  const session = createLayoutSession();
  for (let revision = 0; revision < 2; revision++)
    expect(layoutSemanticDocument(part, revision, { ...settings, session }).pages).toEqual(
      fresh.pages
    );
  return fresh;
}

/** The text of each page that is inside its cell or merged cell, in document order. */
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
const bodyTables = (layout: SemanticLayout): TableFragmentRecord[] =>
  layout.pages.flatMap((page) =>
    page.fragments.filter((block): block is TableFragmentRecord => block.kind === 'table')
  );
const rowHeights = (layout: SemanticLayout) =>
  bodyTables(layout).map((placed) => placed.rows.map((r) => [r.rowIndex, r.box.height]));

/** `inner` in the body, and in the one cell of an outer table. */
const places = {
  'in the body': (inner: string) => inner,
  'inside a cell': (inner: string) => table(1, auto(`${inner}<w:p/>`)),
};

for (const [place, wrap] of Object.entries(places))
  describe(`a merge that a page break cuts ${place}`, () => {
    test('keeps its rows in place and continues its text beside the next rows', () => {
      const inner = table(
        2,
        auto(head(lines('m', 6)), lines('x', 2)),
        auto(covered, lines('y', 2)),
        auto(covered, lines('z', 2))
      );
      expect(visibleText(layoutOf(lines('b', 3) + wrap(inner)))).toEqual([
        ['b0', 'b1', 'b2', 'm0', 'm1', 'm2', 'x0', 'x1', 'y0'],
        ['m3', 'm4', 'm5', 'y1', 'z0', 'z1'],
      ]);
    });

    test('continues text taller than its two rows, and only the last row grows', () => {
      const inner = table(2, auto(head(lines('m', 8)), p('x')), auto(covered, p('y')));
      expect(visibleText(layoutOf(lines('b', 2) + wrap(inner)))).toEqual([
        ['b0', 'b1', 'm0', 'm1', 'm2', 'm3', 'x', 'y'],
        ['m4', 'm5', 'm6', 'm7'],
      ]);
    });

    test('clips the text at an exact last row and does not grow a row above it', () => {
      const inner = table(
        2,
        auto(head(lines('m', 8)), p('x')),
        auto(covered, p('y')),
        row(height(3), covered, p('z'))
      );
      const seen = visibleText(layoutOf(lines('b', 3) + wrap(inner)));
      expect(seen).toEqual([
        ['b0', 'b1', 'b2', 'm0', 'm1', 'x', 'y'],
        ['m2', 'm3', 'm4', 'z'],
      ]);
    });

    test('clips the text of two rows at an exact last row', () => {
      const inner = table(2, auto(head(lines('m', 8)), p('x')), row(height(3), covered, p('y')));
      expect(visibleText(layoutOf(lines('b', 4) + wrap(inner)))).toEqual([
        ['b0', 'b1', 'b2', 'b3', 'm0', 'x'],
        ['m1', 'm2', 'm3', 'y'],
      ]);
    });

    test('starts no empty last row for text that ends above it', () => {
      const inner = table(
        2,
        auto(head(lines('m', 2)), lines('x', 3)),
        row('<w:cantSplit/>', covered, lines('y', 2))
      );
      const layout = layoutOf(lines('b', 3) + wrap(inner));
      expect(visibleText(layout)).toEqual([
        ['b0', 'b1', 'b2', 'm0', 'm1', 'x0', 'x1', 'x2'],
        ['y0', 'y1'],
      ]);
      if (place === 'in the body')
        expect(rowHeights(layout)).toEqual([
          [[0, 30]],
          [
            [0, 0],
            [1, 20],
          ],
        ]);
    });
  });

describe('a table in a merged cell headed in an exact row', () => {
  /** An outer merge from a one-line exact row, with room below for all of `inner`. */
  const outer = (inner: string, last = '') =>
    table(1, row(height(1), head(`${inner}<w:p/>`)), row(last, covered));

  test('shows the rows of the table after the break', () => {
    const inner = table(2, ...names('x', 0, 9).map((x) => auto(p(x), p(x.replace('x', 'y')))));
    expect(
      visibleText(layoutOf(outer(inner)))
        .flat()
        .toSorted()
    ).toEqual([...names('x', 0, 9), ...names('y', 0, 9)]);
  });

  test('shows the text of a merge inside the table', () => {
    const inner = table(
      2,
      row(height(1), head(lines('m', 9)), p('x')),
      auto(covered, p('y')),
      auto(p('u'), p('v'))
    );
    const seen = visibleText(layoutOf(outer(inner)));
    expect(seen.length).toBe(2);
    expect(seen.flat()).toEqual(expect.arrayContaining([...names('m', 0, 9), 'x', 'y', 'u', 'v']));
  });

  test('shows each text once when the last outer row moves to the next page', () => {
    // The outer text continues in the head row of the inner merge, and must not start it again.
    for (const last of ['<w:cantSplit/>', height(5, 'atLeast')])
      for (const above of [0, 1, 2, 3])
        for (const [x, y] of [
          [1, 3],
          [3, 3],
          [5, 2],
        ]) {
          const inner = table(
            2,
            auto(head(lines('m', 4)), lines('x', x!)),
            auto(covered, lines('y', y!))
          );
          const seen = visibleText(layoutOf(lines('b', above) + outer(inner, last))).flat();
          expect(seen.toSorted()).toEqual(
            [
              ...names('b', 0, above),
              ...names('m', 0, 4),
              ...names('x', 0, x!),
              ...names('y', 0, y!),
            ].toSorted()
          );
        }
  });

  test('shows the text of a merge below several merged cells headed in exact rows', () => {
    for (const depth of [2, 3, 8]) {
      let inner = lines('m', 6);
      const expected = ['s', ...names('m', 0, 6)];
      for (let level = 0; level < depth; level++) {
        const text = names('abcdefgh'[level]!, 0, 5);
        expected.push(...text);
        inner = table(
          2,
          row(height(1), head(level ? `${inner}<w:p/>` : inner), p(text[0]!)),
          auto(covered, text.slice(1, 4).map(p).join('')),
          auto(covered, p(text[4]!))
        );
      }
      expect([
        depth,
        visibleText(layoutOf(p('s') + inner))
          .flat()
          .toSorted(),
      ]).toEqual([depth, expected.toSorted()]);
    }
  });

  test('continues a merge whose fixed head row shows none of the rows below it', () => {
    for (let above = 0; above < 6; above++) {
      const inner = table(
        1,
        row(height(1.5), head(lines('m', 2))),
        auto(covered),
        auto(head(lines('n', 4)))
      );
      const middle = table(1, row(height(1), head(inner + p('i'))), row('<w:cantSplit/>', covered));
      const outer = table(1, auto(`${table(1, auto(head(middle + p('j'))))}<w:p/>`));
      expect(
        visibleText(layoutOf(lines('b', above) + outer + p('e')))
          .flat()
          .toSorted()
      ).toEqual(
        [
          ...names('b', 0, above),
          'e',
          'i',
          'j',
          ...names('m', 0, 2),
          ...names('n', 0, 4),
        ].toSorted()
      );
    }
  });

  test('continues fixed head rows below the carry depth', () => {
    let content = lines('m', 12);
    for (let level = 0; level < 7; level++)
      content = table(
        2,
        row(height(1), head(`${content}<w:p/>`), p(`q${level}`)),
        auto(covered, lines('r', 3)),
        auto(covered, p(`w${level}`))
      );
    expect(
      visibleText(layoutOf(p('b') + content))
        .flat()
        .toSorted()
    ).toEqual(
      [
        'b',
        ...names('m', 0, 12),
        ...names('q', 0, 7),
        ...names('w', 0, 7),
        ...Array.from({ length: 7 }, () => names('r', 0, 3)).flat(),
      ].toSorted()
    );
  });

  test('shows the last rows of a table whose fixed rows end in the last row of the merge', () => {
    // The page cut shortens a fixed row, so the last piece is placed as it was measured.
    for (const place of Object.values(places))
      for (const valign of ['top', 'bottom'])
        for (let above = 0; above < 7; above++) {
          const tall = `<w:tcPr><w:vMerge w:val="restart"/><w:vAlign w:val="${valign}"/></w:tcPr>`;
          for (const inner of [
            table(1, ...[2, 2, 3].map((n, i) => row(height(n), p(`i${i}`))), auto(p('i3'))),
            table(2, row(height(3), tall + lines('i', 4)), row(height(5, 'atLeast'), covered)),
          ]) {
            const merge = table(
              2,
              row(height(2), head(`${inner}<w:p/>`), p('x')),
              auto(covered, p('y'))
            );
            expect([
              above,
              visibleText(layoutOf(lines('b', above) + place(merge) + p('e')))
                .flat()
                .toSorted(),
            ]).toEqual([
              above,
              [...names('b', 0, above), 'e', ...names('i', 0, 4), 'x', 'y'].toSorted(),
            ]);
          }
        }
  });

  test('shows the text of two merges that overlap below a fixed head row', () => {
    const inner = table(
      2,
      row(height(1.5), head(lines('u', 4)), head(lines('v', 6))),
      auto(covered, covered),
      auto(p('z'), covered)
    );
    for (let above = 0; above < 7; above++) {
      const merge = table(2, row(height(2), head(`${inner}<w:p/>`), p('x')), auto(covered, p('y')));
      expect([
        above,
        visibleText(layoutOf(lines('b', above) + merge))
          .flat()
          .toSorted(),
      ]).toEqual([
        above,
        [
          ...names('b', 0, above),
          ...names('u', 0, 4),
          ...names('v', 0, 6),
          'x',
          'y',
          'z',
        ].toSorted(),
      ]);
    }
  });

  test('keeps the height of fixed rows that hold the text of a merge', () => {
    // The four lines fit the two fixed rows exactly, so a row shortened at the break hides one.
    const inner = table(
      2,
      row(height(2), head(lines('u', 4)), p('a')),
      row(height(2), covered, p('c')),
      auto(p('z'), p('d'))
    );
    const bodies = [
      [table(1, auto(`${inner}<w:p/>`)), 'acdz'],
      ...['', height(2), height(2, 'atLeast')].map((outerHead) => [
        table(2, row(outerHead, head(`${inner}<w:p/>`), p('x')), auto(covered, p('y'))),
        'acdxyz',
      ]),
    ];
    for (const mode of [12, 15])
      for (const [index, [body, rest]] of bodies.entries())
        for (let above = 0; above < 7; above++) {
          const seen = visibleText(layoutOf(lines('b', above) + body, mode)).flat();
          expect([mode, index, above, seen.toSorted()]).toEqual([
            mode,
            index,
            above,
            [...names('b', 0, above), ...names('u', 0, 4), ...rest!].toSorted(),
          ]);
        }
  });

  test('keeps the rows of a merge on the page when a merged cell around it clips', () => {
    // The page break in the cell stops the outer merge, so a row that moved would be hidden.
    const inner = table(
      2,
      row(height(2, 'atLeast'), head(lines('u', 5)), p('a')),
      row(height(3, 'atLeast'), covered, p('c'))
    );
    const middle = table(2, auto(head(`${inner}<w:p/>`), p('x')), auto(covered, p('y')));
    const body = table(
      2,
      row(height(3), head(`${middle}<w:p><w:r><w:br w:type="page"/></w:r></w:p>`), p('k')),
      auto(covered, p('l'))
    );
    for (const mode of [12, 15])
      expect(visibleText(layoutOf(body, mode)).flat()).toEqual(
        expect.arrayContaining(['u0', 'u1', 'u2', 'a', 'x', 'k', 'l'])
      );
  });

  test('lays out a merge that starts in a fixed header row', () => {
    const inner = table(1, row(`${height(1)}<w:tblHeader/>`, head(lines('m', 7))), auto(covered));
    expect(visibleText(layoutOf(outer(inner))).flat()).toEqual(names('m', 0, 7));
  });

  test('lays out a merge whose text ends above its last rows', () => {
    // The page ends in the rows that the merge only covers. Text follows the table in the cell.
    for (let count = 1; count < 8; count++) {
      const inner = table(
        1,
        auto(p('x')),
        auto(head(lines('m', count))),
        auto(covered),
        auto(covered)
      );
      const body = table(2, row(height(1), head(inner + p('e')), p('s')), auto(covered, p('t')));
      expect(visibleText(layoutOf(body)).flat().toSorted()).toEqual(
        ['e', ...names('m', 0, count), 's', 't', 'x'].toSorted()
      );
    }
  });
});

test('a head row that only merged cells hold is one line tall and shows its text', () => {
  // `w:cantSplit` (§17.4.6) holds the grown last row together, so it starts on the next page.
  for (const place of [
    (inner: string) => inner,
    (inner: string) => table(1, auto(`${inner}<w:p/>`)),
  ])
    for (const columns of [1, 2]) {
      const inner = table(
        columns,
        auto(...Array.from({ length: columns }, (_, column) => head(lines('mn'[column]!, 7)))),
        row('<w:cantSplit/>', ...Array<string>(columns).fill(covered))
      );
      const pages = visibleText(layoutOf(place(inner)));
      const text = (from: number, to: number) =>
        [...'mn'].slice(0, columns).flatMap((prefix) => names(prefix, from, to));
      expect(pages[0]).toEqual(text(0, 1));
      expect(pages[1]).toEqual(text(1, 7));
    }
});

/** `inner` with single borders of `eighths` of a point and cell margins of `twips`. */
const framed = (inner: string, eighths: number, twips = 0) => {
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map((side) => `<w:${side} w:val="single" w:sz="${eighths}"/>`)
    .join('');
  return inner
    .replace('<w:tblCellMar>', `<w:tblBorders>${borders}</w:tblBorders><w:tblCellMar>`)
    .replaceAll('w:w="0"', `w:w="${twips}"`);
};

test('a last row that a page break cuts leaves text for the next page', () => {
  // The border at the break can be thinner than the table's last one, so one line more fits there.
  for (let above = 0; above < 6; above++)
    for (let count = 3; count < 9; count++) {
      const inner = framed(
        table(2, auto(head(lines('m', count)), p('x')), auto(covered, p('y'))),
        24,
        40
      );
      const outer = framed(table(1, auto('INNER<w:p/>')), 8).replace('INNER', inner);
      expect(
        visibleText(layoutOf(lines('b', above) + outer))
          .flat()
          .toSorted()
      ).toEqual([...names('b', 0, above), ...names('m', 0, count), 'x', 'y'].toSorted());
    }
});

test('a row of a merge that opens a page also holds the top border of the table', () => {
  // `w:tblCellSpacing` (§17.4.45) separates the borders, so the first row on a page holds one more.
  const gap = (text: string, twips: number) =>
    `<w:p><w:pPr><w:spacing w:line="${twips}" w:lineRule="exact"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  for (const place of Object.values(places))
    for (let twips = 200; twips <= 520; twips += 20) {
      const inner = framed(
        table(2, auto(head(p('m')), p('x')), auto(covered, gap('y', twips) + gap('z', twips))),
        48
      ).replace('<w:tblCellMar>', '<w:tblCellSpacing w:w="30" w:type="dxa"/><w:tblCellMar>');
      const layout = layoutOf(lines('b', 3) + place(inner) + p('e'));
      const text = JSON.stringify(layout.pages);
      for (const name of ['m', 'x', 'y', 'z', 'e']) expect(text).toContain(`"${name}"`);
    }
});

test('a row that starts a merge and opens a page also holds the top border of the table', () => {
  // The outer border is thicker than the inside one, so the row is taller where it opens a page.
  // The heights end where the minimum alone fills a page.
  for (const place of Object.values(places))
    for (let twips = 700; twips <= 1190; twips += 10) {
      const minimum = `<w:trHeight w:val="${twips}" w:hRule="atLeast"/>`;
      const rows = (first: string, second: string) =>
        framed(
          table(2, auto(p('a'), p('b')), row(minimum, first, p('x')), auto(second, p('y'))),
          48
        ).replace(/(<w:insideH [^>]*w:sz=")48/, (_, start) => `${start}4`);
      const merged = layoutOf(place(rows(head(p('m')), covered)) + p('e'));
      const plain = layoutOf(place(rows(p('m'), '<w:p/>')) + p('e'));
      expect(visibleText(merged)).toEqual(visibleText(plain));
    }
});

test('a table in a cell has the same rows when the row around it opens a page', () => {
  // `w:tblCellSpacing` (§17.4.45): the gap at a page break belongs to the outer row only.
  const spaced = (inner: string) =>
    inner.replace('<w:tblCellMar>', '<w:tblCellSpacing w:w="20" w:type="dxa"/><w:tblCellMar>');
  const inner = spaced(framed(table(1, auto(p('n0')), auto(p('n1'))), 24));
  const heights = (...above: string[]) => {
    const rows = spaced(framed(table(1, ...above, auto('INNER<w:p/>')), 8));
    const placed = bodyTables(layoutOf(rows.replace('INNER', inner)))
      .at(-1)!
      .rows.at(-1)!;
    const nested = placed.cells[0]!.blocks.find((block) => block.kind === 'table');
    return (nested as TableFragmentRecord).rows.map((r) => r.box.height);
  };
  const alone = heights();
  expect(alone).toHaveLength(2);
  expect(heights(auto(lines('b', 5)))).toEqual(alone);
});

test('a row that stays whole splits when its merged text does not fit below the header rows', () => {
  // `w:cantSplit` (§17.4.6) and `w:tblHeader` (§17.4.49).
  for (let twips = 0; twips <= 200; twips += 20)
    for (let count = 4; count < 12; count++) {
      const inner = framed(
        table(
          1,
          row('<w:tblHeader/>', p('h')),
          row(`<w:trHeight w:val="${600 + twips}" w:hRule="atLeast"/>`, head(lines('m', count))),
          row('<w:cantSplit/>', covered)
        ),
        4,
        60
      );
      const shown = visibleText(layoutOf(inner, 15)).flat();
      expect(shown.filter((text) => text !== 'h')).toEqual(names('m', 0, count));
    }
});

test('header rows that leave no line of room do not repeat above merged text', () => {
  // `w:tblHeader` (§17.4.49) above a merge of a table with `w:tblCellSpacing` (§17.4.45).
  for (let twips = 740; twips <= 1000; twips += 20)
    for (const count of [7, 9, 12]) {
      const header = row(
        '<w:tblHeader/>',
        `<w:p><w:pPr><w:spacing w:line="${twips}" w:lineRule="exact"/></w:pPr><w:r><w:t>h</w:t></w:r></w:p>`
      );
      const inner = table(1, header, auto(head(lines('m', count))), auto(covered)).replace(
        '<w:tblCellMar>',
        '<w:tblCellSpacing w:w="20" w:type="dxa"/><w:tblCellMar>'
      );
      const shown = visibleText(layoutOf(inner, 15)).flat();
      expect([twips, shown.filter((text) => text !== 'h')]).toEqual([twips, names('m', 0, count)]);
    }
});

test('a merge ends when repeated header rows leave no room for a line on any page', () => {
  // `w:tblHeader` (§17.4.49). The text runs past the page bottom, as in an ordinary row.
  const spacer =
    '<w:p><w:pPr><w:spacing w:line="100" w:lineRule="exact"/></w:pPr><w:r><w:t>s</w:t></w:r></w:p>';
  const header = row('<w:tblHeader/>', lines('h', 5) + spacer);
  const inner = framed(table(1, auto(head(lines('m', 3))), auto(covered)), 24);
  const layout = layoutOf(table(1, header, auto(`${inner}<w:p/>`)) + p('e'));
  expect(layout.pages.length).toBeLessThan(6);
  const text = JSON.stringify(layout.pages);
  for (const name of [...names('m', 0, 3), 'e']) expect(text).toContain(`"${name}"`);
});

test('a table past the carry depth keeps all of its merged text', () => {
  for (const depth of [3, 4, 5, 7]) {
    let inner = table(1, auto(head(lines('m', 5))), auto(covered));
    for (let level = 0; level < depth; level++) inner = table(1, auto(`${inner}<w:p/>`));
    expect([depth, visibleText(layoutOf(lines('b', 3) + inner)).flat()]).toEqual([
      depth,
      [...names('b', 0, 3), ...names('m', 0, 5)],
    ]);
  }
});

test('a fixed row nearly as tall as the page keeps its place in a table in a cell', () => {
  // The bottom border (`w:tblBorders`, `CT_TblBorders`, §17.4.38) closes the last row. An empty
  // page holds the `exact` height of the row, so the border alone does not refuse the row.
  for (let twips = 1000; twips <= 1200; twips += 10) {
    const fixed = `<w:trHeight w:val="${twips}" w:hRule="exact"/>`;
    const bodies = [
      { rows: [auto(head(lines('m', 2))), row(fixed, covered)], text: names('m', 0, 2) },
      { rows: [row(fixed, p('m0'))], text: ['m0'] },
    ];
    for (const { rows, text } of bodies) {
      const inner = framed(table(1, ...rows), 24);
      const layout = layoutOf(framed(table(1, auto(`${inner}<w:p/>`)), 24) + p('e'));
      expect([twips, visibleText(layout).flat()]).toEqual([twips, [...text, 'e']]);
    }
  }
});
