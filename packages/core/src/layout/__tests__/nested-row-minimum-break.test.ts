// A row of a nested table with a minimum height (`w:trHeight`, `CT_Height`, ECMA-376 Part 1
// §17.4.80, `ST_HeightRule` `atLeast`, §17.18.37) starts below other content only where that
// minimum fits. Otherwise it moves to the next page, and splits only when that page cannot
// hold it. A row whose minimum fits splits where the page ends. Before compatibility mode 15
// (`w:compatSetting`, `CT_CompatSetting`, §17.15.3.4), the first row of a nested table that
// opens its cell starts where one line fits.
//
// The page body is 144pt and each line is 12pt. Nine lines and the outer row `L0` leave 24pt,
// and ten lines leave 12pt. The next outer cell holds a nested table with one row of the lines
// T0 to T5, and the lines U0 to U3. The first test checks the page breaks
// in compatibility mode 15.

import { expect, test } from 'bun:test';
import { readOoxmlPart, serializeOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { applyTreeOp, type TreeDocOp } from '../../store/store/tree-ops.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type {
  BlockFragmentRecord,
  LineRecord,
  SemanticLayout,
  TableFragmentRecord,
} from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const HEADER = '<w:tblHeader/>';
const p = (text: string) =>
  '<w:p><w:pPr><w:widowControl w:val="0"/>' +
  '<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr>' +
  `<w:r><w:t>${text}</w:t></w:r></w:p>`;
const names = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${prefix}${index}`);
const many = (prefix: string, count: number) => names(prefix, count).map(p).join('');
const cell = (content: string, properties = '') =>
  `<w:tc><w:tcPr>${properties}</w:tcPr>${content}</w:tc>`;
const row = (content: string, properties = '') =>
  `<w:tr><w:trPr>${properties}</w:trPr>${cell(content)}</w:tr>`;
/** A fixed table without borders. Each cell has a top and bottom margin of `margin` twips. */
const table = (rows: string, { width = 6000, columns = 1, margin = 0, position = '' } = {}) =>
  `<w:tbl><w:tblPr>${position}<w:tblW w:w="${width}" w:type="dxa"/><w:tblLayout w:type="fixed"/>` +
  '<w:tblCellMar>' +
  ['top', 'left', 'bottom', 'right']
    .map((side, index) => `<w:${side} w:w="${index % 2 ? 0 : margin}" w:type="dxa"/>`)
    .join('') +
  `</w:tblCellMar></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${width / columns}"/>`.repeat(columns)}` +
  `</w:tblGrid>${rows}</w:tbl>`;
/** `w:trHeight` in points. An empty rule leaves `w:hRule` out. */
const height = (points: number, rule = 'atLeast') =>
  `<w:trHeight w:val="${points * 20}"${rule && ` w:hRule="${rule}"`}/>`;

const load = (body: string) => {
  const read = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
};
const optionsOf = (compatibilityMode: number | undefined = 15) => ({
  geometry: { width: 400, height: 144, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
  measurer: createFixedMeasurer(6, 12),
  compatibilityMode,
});
/** `leads` lines, the outer row `L0`, and an outer row with `inner` above the lines `U`. */
const source = (inner: string, leads = 9, outerProperties = '') =>
  load(
    many('P', leads) + table(row(p('L0')) + row(inner + many('U', 4), outerProperties)) + p('END')
  );
const nestedRow = (properties = '', lines = 6) =>
  table(row(many('T', lines), properties), { width: 3000 });

const lineText = (line: LineRecord) => line.spans.map((span) => span.text).join('');
const linesIn = (block: BlockFragmentRecord): string[] =>
  block.kind === 'paragraph'
    ? block.lines.map(lineText)
    : block.rows.flatMap((r) => r.cells.flatMap((c) => c.blocks.flatMap(linesIn)));
/** The texts on each page that start with one of `prefixes`. */
const pagesOf = (layout: SemanticLayout, prefixes = 'T') =>
  layout.pages.map((page) =>
    page.fragments.flatMap(linesIn).filter((text) => prefixes.includes(text[0]!))
  );
const nestedOn = (layout: SemanticLayout, page: number): TableFragmentRecord[] =>
  layout.pages[page]!.fragments.flatMap((outer) =>
    outer.kind === 'table'
      ? outer.rows.flatMap((r) =>
          r.cells.flatMap((c) =>
            c.blocks.filter((block): block is TableFragmentRecord => block.kind === 'table')
          )
        )
      : []
  );
const layAll = (part: ReturnType<typeof load>, mode?: number) => {
  const layout = layoutSemanticDocument(part, 0, optionsOf(mode));
  // A second pass over the same session gives the same pages.
  const session = createLayoutSession();
  for (let revision = 0; revision < 2; revision++)
    expect(layoutSemanticDocument(part, revision, { ...optionsOf(mode), session }).pages).toEqual(
      layout.pages
    );
  return layout;
};
const T = names('T', 6);
const SPLIT = [T.slice(0, 2), T.slice(2)];
/** The pages of `T`, without the empty pages after them. */
const nestedPages = (layout: SemanticLayout) => {
  const pages = pagesOf(layout);
  while (pages.at(-1)?.length === 0) pages.pop();
  return pages;
};
type Paragraph = Extract<BlockFragmentRecord, { kind: 'paragraph' }>;
const paragraphsIn = (block: BlockFragmentRecord): Paragraph[] =>
  block.kind === 'paragraph'
    ? [block]
    : block.rows.flatMap((r) => r.cells.flatMap((c) => c.blocks.flatMap(paragraphsIn)));
/** The top of the paragraph `text` on `page`. */
const topOf = (layout: SemanticLayout, page: number, text: string) =>
  layout.pages[page]!.fragments.flatMap(paragraphsIn).find((block) =>
    block.lines.some((line) => lineText(line) === text)
  )?.box.y;
const expectInsidePages = (layout: SemanticLayout) => {
  for (const page of layout.pages)
    for (const fragment of page.fragments)
      expect(fragment.box.y + fragment.box.height).toBeLessThanOrEqual(144.001);
};

for (const outer of ['', HEADER]) {
  const marked = outer ? ' in an outer row with an ignored header marker' : '';
  test(`a nested row starts only where its minimum height fits${marked}`, () => {
    const at = (properties: string, leads = 9) =>
      nestedPages(layAll(source(nestedRow(properties), leads, outer)));
    // 24pt are left.
    for (const properties of ['', height(6), height(18), height(24)])
      expect(at(properties)).toEqual(SPLIT);
    for (const points of [25, 48, 100]) expect(at(height(points))).toEqual([[], T]);
    // 12pt are left.
    expect(at(height(84), 10)).toEqual([[], T]);
    expect(at(HEADER + height(84), 10)).toEqual([[], T]);
  });
}

test('a height without a rule is a minimum, and an automatic or exact height keeps its rule', () => {
  const at = (properties: string) => nestedPages(layAll(source(nestedRow(properties))));
  // Without w:hRule, the row height sets a minimum.
  expect(at(height(48, ''))).toEqual([[], T]);
  expect(at(height(24, ''))).toEqual(SPLIT);
  expect(at(height(48, 'auto'))).toEqual(SPLIT);
  // An exact row keeps its box and clips, whether a minimum of that height fits or not.
  const exact = layAll(source(nestedRow(height(24, 'exact'))));
  expect(nestedOn(exact, 0).map((t) => t.box.height)).toEqual([24]);
});

test('the padding of the row counts toward its minimum', () => {
  // 24pt are left. Cell margins of 3pt above and below leave 18pt for the minimum.
  const at = (points: number) =>
    pagesOf(
      layAll(source(table(row(many('T', 6), height(points)), { width: 3000, margin: 60 })))
    )[0];
  expect(at(18)).toEqual(['T0']);
  expect(at(19)).toEqual([]);
});

test('a later nested row moves alone, and content shorter than the minimum moves too', () => {
  const rows = (properties: string) =>
    table(row(p('T0')) + row(p('T1'), properties), { width: 3000 });
  expect(nestedPages(layAll(source(rows(height(12)))))).toEqual([['T0', 'T1']]);
  const layout = layAll(source(rows(height(30))));
  expect(nestedPages(layout)).toEqual([['T0'], ['T1']]);
  expect(nestedOn(layout, 1).map((t) => [t.box.y, t.box.height])).toEqual([[0, 30]]);
});

test('a minimum or content taller than a page starts on a fresh page and splits there', () => {
  const tall = names('T', 30);
  const at = (mode: number, points: number) => {
    const layout = layAll(source(nestedRow(height(points), 30)), mode);
    expect(pagesOf(layout, 'UE').flat()).toEqual([...names('U', 4), 'END']);
    expectInsidePages(layout);
    return nestedPages(layout);
  };
  const moved = [[], tall.slice(0, 12), tall.slice(12, 24), tall.slice(24)];
  for (const mode of [15, 14, 11])
    for (const points of [144, 300]) expect(at(mode, points)).toEqual(moved);
  expect(at(15, 84)).toEqual(moved);
  // A page can hold a minimum of 84pt, so before mode 15 the row that opens its cell yields it.
  for (const mode of [14, 11])
    expect(at(mode, 84)).toEqual([
      tall.slice(0, 2),
      tall.slice(2, 14),
      tall.slice(14, 26),
      tall.slice(26),
    ]);
  // Nothing precedes the row on the first page, so it does not move.
  const first = layAll(load(table(row(nestedRow(height(300), 30) + p('U0')))));
  expect(pagesOf(first)[0]).toEqual(names('T', 12));
});

test('before mode 15, the nested row that opens its cell starts where one line fits', () => {
  // 24pt are left. A height without w:hRule is a minimum too.
  for (const rule of ['atLeast', '']) {
    for (const mode of [14, 12, 11]) {
      const layout = layAll(source(nestedRow(height(48, rule))), mode);
      expect(nestedPages(layout)).toEqual(SPLIT);
      expect(pagesOf(layout, 'U')).toEqual([[], names('U', 4)]);
      expect(nestedOn(layout, 0).map((t) => [t.box.y, t.box.height])).toEqual([[120, 24]]);
      // The lines after the table start directly below its last line.
      expect([topOf(layout, 1, 'T2'), topOf(layout, 1, 'U0')]).toEqual([0, 48]);
      expectInsidePages(layout);
    }
    const later = layAll(source(nestedRow(height(48, rule))), 15);
    expect(nestedPages(later)).toEqual([[], T]);
    expect(topOf(later, 1, 'U0')).toBe(72);
  }
  // 12pt are left.
  expect(nestedPages(layAll(source(nestedRow(height(48)), 10), 14))).toEqual([['T0'], T.slice(1)]);
});

test('before mode 15, a nested row that yields its minimum ends at the page bottom', () => {
  // All of the text fits in 24pt, so the row ends there and U0 opens the next page.
  const short = layAll(source(nestedRow(height(48), 1)), 14);
  expect(nestedPages(short)).toEqual([['T0']]);
  expect(nestedOn(short, 0).map((t) => t.box.height)).toEqual([24]);
  expect(pagesOf(short, 'U')).toEqual([[], names('U', 4)]);
  expect(topOf(short, 1, 'U0')).toBe(0);
  expectInsidePages(short);
  expect(nestedPages(layAll(source(nestedRow(height(48), 1)), 15))).toEqual([[], ['T0']]);

  // Two lines stay, and the other twelve fill the next page.
  const lines = names('T', 14);
  const long = layAll(source(nestedRow(height(84), 14)), 14);
  expect(nestedPages(long)).toEqual([lines.slice(0, 2), lines.slice(2)]);
  expect(pagesOf(long, 'U')).toEqual([[], [], names('U', 4)]);
  expect(topOf(long, 2, 'U0')).toBe(0);
  expectInsidePages(long);
  expect(nestedPages(layAll(source(nestedRow(height(84), 14)), 15))).toEqual([
    [],
    lines.slice(0, 12),
    lines.slice(12),
  ]);
});

test('only a nested row that opens every cell around it yields its minimum', () => {
  const minimum = nestedRow(height(48));
  const wide = (rows: string) => table(rows, { width: 4000 });
  for (const mode of [15, 14, 12, 11]) {
    // S0 comes first in the cell, in the cell one level down, or in the row above that cell.
    for (const inner of [
      p('S0') + minimum,
      wide(row(p('S0') + minimum)),
      wide(row(p('S0')) + row(minimum)),
    ]) {
      const layout = layAll(source(inner, 8), mode);
      expect(pagesOf(layout, 'ST')).toEqual([['S0'], T]);
      expect(pagesOf(layout, 'U').flat()).toEqual(names('U', 4));
    }
    // A later nested row moves alone.
    const later = table(row(p('T0')) + row(p('T1'), height(30)), { width: 3000 });
    expect(nestedPages(layAll(source(later), mode))).toEqual([['T0'], ['T1']]);
  }
  // Every table opens its cell.
  expect(nestedPages(layAll(source(wide(row(minimum))), 14))).toEqual(SPLIT);
});

test('before mode 15, a row that keeps whole and a positioned table keep the minimum', () => {
  const position = '<w:tblpPr w:vertAnchor="text" w:horzAnchor="margin" w:tblpY="1"/>';
  for (const mode of [14, 11]) {
    for (const properties of [HEADER, '<w:cantSplit/>'])
      expect(nestedPages(layAll(source(nestedRow(properties + height(48))), mode))).toEqual([
        [],
        T,
      ]);
    const float = table(row(many('T', 6), height(48)), { width: 3000, position });
    expect(nestedPages(layAll(source(float), mode))).toEqual([[], T]);
  }
});

test('a table two levels down follows the same rule', () => {
  const at = (points: number) =>
    nestedPages(layAll(source(table(row(nestedRow(height(points))), { width: 4000 }))));
  expect(at(24)).toEqual(SPLIT);
  expect(at(48)).toEqual([[], T]);
});

test('a floating nested table moves with its anchor paragraph', () => {
  const position = '<w:tblpPr w:vertAnchor="text" w:horzAnchor="margin" w:tblpY="1"/>';
  const at = (points: number) =>
    layAll(source(table(row(many('T', 6), height(points)), { width: 3000, position })));
  const layout = at(48);
  expect(nestedPages(layout)).toEqual([[], T]);
  expect(pagesOf(layout, 'U')[0]).toEqual([]);
  expect(nestedPages(at(18))[0]!.length).toBeGreaterThan(0);
});

test('repeated outer header rows keep all nested text inside the page', () => {
  // `w:tblHeader` (`CT_OnOff`, §17.4.49) repeats the header row. It takes 12pt of each page,
  // which leaves 132pt below it. 24pt are left on the first page.
  const outer = (points: number, lines: number) =>
    load(
      many('P', 8) +
        table(
          row(p('H'), HEADER) + row(p('L0')) + row(nestedRow(height(points), lines) + many('U', 2))
        ) +
        p('END')
    );
  for (const mode of [11, 14, 15])
    for (const points of [48, 84, 130, 140, 300])
      for (const lines of [6, 14]) {
        const layout = layAll(outer(points, lines), mode);
        // Before mode 15, the row that opens its cell yields a minimum below the 144pt page
        // height. The repeated header row does not lower that limit, so 140pt yields too.
        const yields = mode < 15 && points < 144;
        expect(pagesOf(layout)[0]).toEqual(yields ? ['T0', 'T1'] : []);
        expect(pagesOf(layout)[1]![0]).toBe(yields ? 'T2' : 'T0');
        expect(pagesOf(layout).flat()).toEqual(names('T', lines));
        expect(pagesOf(layout, 'U').flat()).toEqual(names('U', 2));
        for (const page of layout.pages)
          for (const fragment of page.fragments)
            expect(fragment.box.y + fragment.box.height).toBeLessThanOrEqual(144.001);
      }
});

test('a nested row in a merged cell splits, and a row that heads a merge can move', () => {
  // `w:vMerge` (`CT_VMerge`, §17.4.84) over fixed rows of 12pt, 40pt, and 40pt. The page ends
  // below the second row, and the rest of the merge holds only 40pt.
  const covered = (text: string) =>
    `<w:tr><w:trPr>${height(40, 'exact')}</w:trPr>${cell('<w:p/>', '<w:vMerge/>')}${cell(p(text))}</w:tr>`;
  const merged = (points: number) =>
    load(
      many('P', 6) +
        table(
          `<w:tr><w:trPr>${height(12, 'exact')}</w:trPr>` +
            `${cell(p('T0') + nestedRow(height(points), 2).replaceAll('>T', '>TT') + p('T9'), '<w:vMerge w:val="restart"/>')}` +
            `${cell(p('M0'))}</w:tr>${covered('M1')}${covered('M2')}`,
          { columns: 2 }
        )
    );
  for (const mode of [14, 15])
    expect(pagesOf(layAll(merged(60), mode))).toEqual([['T0', 'TT0', 'TT1'], ['T9']]);

  // The first nested row heads a merge. From mode 15 its minimum moves it, as in other rows, and a
  // minimum taller than a page does not.
  const own = (properties: string) =>
    table(
      `<w:tr><w:trPr>${properties}</w:trPr>${cell(p('T0'), '<w:vMerge w:val="restart"/>')}${cell(many('T', 4).replaceAll('>T', '>TT'))}</w:tr>` +
        `<w:tr>${cell('<w:p/>', '<w:vMerge/>')}${cell(p('T9'))}</w:tr>`,
      { width: 3000, columns: 2 }
    );
  const split = [
    ['T0', 'TT0', 'TT1'],
    ['TT2', 'TT3', 'T9'],
  ];
  for (const mode of [12, 14, 15]) {
    expect(pagesOf(layAll(source(own('')), mode))).toEqual(split);
    expect(pagesOf(layAll(source(own(height(48))), mode))).toEqual(
      mode < 15 ? split : [[], split.flat()]
    );
    expect(pagesOf(layAll(source(own(height(300))), mode))[0]).toEqual(split[0]!);
  }
});

test('a kept paragraph moves with the row, and a side cell starts on the same page', () => {
  // `w:keepNext` (`CT_OnOff`, §17.3.1.15) holds the lead line to the table that follows it.
  const kept = p('K').replace('<w:pPr>', '<w:pPr><w:keepNext/>');
  for (const points of [48, 300]) {
    const layout = layAll(
      load(many('P', 9) + kept + table(row(nestedRow(height(points)) + p('U0'))))
    );
    expect(pagesOf(layout, 'K')).toEqual(layout.pages.map((_, page) => (page === 1 ? ['K'] : [])));
    expect(pagesOf(layout).flat()).toEqual(T);
    expect(pagesOf(layout)[0]).toEqual([]);
  }
  const side = `<w:tr>${cell(p('S0'))}${cell(nestedRow(height(48)) + p('U0'))}</w:tr>`;
  const layout = layAll(load(many('P', 10) + table(side, { columns: 2 })));
  expect(pagesOf(layout, 'ST')).toEqual([[], ['S0', ...T]]);
});

/**
 * Text added to the first line of `part` wraps it and moves `T` from `before` to `after`, and
 * its deletion moves `T` back. Each edited layout equals a fresh layout of the saved part.
 */
const expectEdits = (
  part: ReturnType<typeof load>,
  mode: number,
  text: string,
  before: string[][],
  after: string[][]
) => {
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache();
  const first = layoutSemanticDocument(part, 0, { ...optionsOf(mode), session, cache });
  expect(nestedPages(first)).toEqual(before);
  const lead = first.pages[0]!.fragments[0]!;
  if (lead.kind !== 'paragraph') throw new Error('expected a paragraph');
  const { paragraphId } = lead;
  const edits: [TreeDocOp, string[][]][] = [
    [{ op: 'insertText', paragraphId, offset: 2, text }, after],
    [{ op: 'deleteText', paragraphId, start: 2, end: 2 + text.length }, before],
  ];
  for (const [index, [op, expected]] of edits.entries()) {
    const edit = applyTreeOp(part, op);
    if (!edit.ok) throw new Error(edit.reason);
    part = edit.part;
    const warm = layoutSemanticDocument(part, index + 1, { ...optionsOf(mode), session, cache });
    const cold = readOoxmlPart(serializeOoxmlPart(part), {
      name: '/word/document.xml',
      contentType: 'app/xml',
    });
    if (!cold.ok) throw new Error(cold.reason);
    expect(nestedPages(warm)).toEqual(expected);
    expect(warm.pages).toEqual(layoutSemanticDocument(cold.part, 0, optionsOf(mode)).pages);
  }
};

test('edits move a nested row with a minimum height as a fresh layout does', () => {
  // Six lines and `L0` leave 60pt, which holds the 48pt minimum but not all of the row.
  const wrapped = ' xxxxxxxxx'.repeat(20);
  const before = [T.slice(0, 5), T.slice(5)];
  expectEdits(source(nestedRow(height(48)), 6), 15, wrapped, before, [[], T]);
});

test('edits that take the room of a minimum split the row before mode 15 and move it after', () => {
  // Seven lines and `L0` leave 48pt, which holds the minimum. One more line leaves 36pt.
  const wrapped = ' xxxxxxxxx'.repeat(9);
  const before = [T.slice(0, 4), T.slice(4)];
  const at = (mode: number, after: string[][]) =>
    expectEdits(source(nestedRow(height(48)), 7), mode, wrapped, before, after);
  at(15, [[], T]);
  for (const mode of [14, 12, 11]) at(mode, [T.slice(0, 3), T.slice(3)]);
});
