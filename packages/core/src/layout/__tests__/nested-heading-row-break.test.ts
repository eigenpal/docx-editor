// A leading header row of a nested table (`w:tblHeader`, `CT_OnOff`, ECMA-376 Part 1 §17.4.49)
// moves whole to the next page, as a `w:cantSplit` row does (`CT_OnOff`, §17.4.6). A page that
// cannot hold the row splits it. An ordinary row splits where the page ends.
//
// The page body is 144pt and each line is 12pt. Ten lines and the outer row `L0` leave 12pt.
// The outer cell then holds a nested table with the lines T0 to T5, and the lines U0 to U3.
// The first three cases use the page breaks of compatibility mode 15.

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
const names = (prefix: string, count: number, from = 0) =>
  Array.from({ length: count }, (_, index) => `${prefix}${from + index}`);
const many = (prefix: string, count: number) => names(prefix, count).map(p).join('');
const cell = (content: string, properties = '') =>
  `<w:tc><w:tcPr>${properties}</w:tcPr>${content}</w:tc>`;
const row = (content: string, properties = '') =>
  `<w:tr><w:trPr>${properties}</w:trPr>${cell(content)}</w:tr>`;
const table = (rows: string, width = 6000, position = '', columns = 1) =>
  `<w:tbl><w:tblPr>${position}<w:tblW w:w="${width}" w:type="dxa"/><w:tblLayout w:type="fixed"/>` +
  '<w:tblCellMar>' +
  ['top', 'left', 'bottom', 'right'].map((side) => `<w:${side} w:w="0" w:type="dxa"/>`).join('') +
  `</w:tblCellMar></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${width / columns}"/>`.repeat(columns)}` +
  `</w:tblGrid>${rows}</w:tbl>`;
const minimum = (twips: number) => `<w:trHeight w:val="${twips}" w:hRule="atLeast"/>`;

const load = (body: string) => {
  const read = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
};
const optionsOf = (compatibilityMode = 15) => ({
  geometry: { width: 400, height: 144, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
  measurer: createFixedMeasurer(6, 12),
  compatibilityMode,
});
/** `leads` lines, the outer row `L0`, and an outer row with `inner` above the lines `U`. */
const source = (inner: string, leads = 10, outerProperties = '') =>
  load(
    many('P', leads) + table(row(p('L0')) + row(inner + many('U', 4), outerProperties)) + p('After')
  );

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
const expectNoRepeat = (layout: SemanticLayout) => {
  for (const [page] of layout.pages.entries())
    for (const nested of nestedOn(layout, page))
      expect(nested.rows.some((placed) => placed.isHeaderRepeat)).toBe(false);
};
const layAll = (part: ReturnType<typeof load>, mode = 15) => {
  const layout = layoutSemanticDocument(part, 0, optionsOf(mode));
  expectNoRepeat(layout);
  // A second pass over the same session gives the same pages.
  const session = createLayoutSession();
  for (let revision = 0; revision < 2; revision++)
    expect(layoutSemanticDocument(part, revision, { ...optionsOf(mode), session }).pages).toEqual(
      layout.pages
    );
  return layout;
};
const T = names('T', 6);

for (const outer of ['', HEADER]) {
  const marked = outer ? ' in an outer row with an ignored header marker' : '';
  test(`a nested header row moves whole${marked}, and an ordinary row splits`, () => {
    const headed = layAll(source(table(row(many('T', 6), HEADER), 3000), 10, outer));
    expect(pagesOf(headed)).toEqual([[], T]);
    expect(pagesOf(headed, 'LU')).toEqual([['L0'], names('U', 4)]);
    expect(nestedOn(headed, 1).map((t) => [t.box.y, t.box.height])).toEqual([[0, 72]]);

    const plain = layAll(source(table(row(many('T', 6)), 3000), 10, outer));
    expect(pagesOf(plain)).toEqual([['T0'], T.slice(1)]);
    expect(pagesOf(plain, 'LU')).toEqual([['L0'], names('U', 4)]);
  });
}

test('a nested header row with a minimum height moves whole', () => {
  // `w:trHeight` (`CT_Height`, §17.4.80) of 84pt, with 12pt or 24pt left on the page.
  for (const leads of [10, 9]) {
    const heading = table(row(many('T', 6), HEADER + minimum(1680)), 3000);
    const layout = layAll(source(heading, leads));
    expect(pagesOf(layout)).toEqual([[], T]);
    expect(nestedOn(layout, 1).map((t) => [t.box.y, t.box.height])).toEqual([[0, 84]]);
  }
});

test('a floating nested table with a header row moves whole below its anchor line', () => {
  // `w:tblpPr` (`CT_TblPPr`, §17.4.57) puts the table 19.35pt below the top of U0.
  const position = '<w:tblpPr w:vertAnchor="text" w:horzAnchor="margin" w:tblpY="387"/>';
  const at = (properties: string) =>
    layAll(source(table(row(many('T', 6), properties), 3000, position)));
  const layout = at(HEADER);
  expect(pagesOf(layout)).toEqual([[], T]);
  expect(pagesOf(layout, 'U')).toEqual([[], names('U', 4)]);
  const [float] = nestedOn(layout, 1);
  expect(float!.floatingWrap).toBeDefined();
  expect(float!.box.y).toBeCloseTo(19.35, 5);
  const anchor = layout.pages[1]!.fragments.flatMap((outer) =>
    outer.kind === 'table' ? outer.rows : []
  )
    .flatMap((r) => r.cells.flatMap((c) => c.blocks))
    .find((block) => block.kind === 'paragraph' && linesIn(block)[0] === 'U0');
  expect(anchor!.box.y).toBe(0);
  // `w:cantSplit` places the same table alike. Without either property the row splits in flow.
  const boxes = (l: SemanticLayout) =>
    l.pages.map((_, page) => nestedOn(l, page).map((t) => t.box));
  expect(boxes(layout)).toEqual(boxes(at('<w:cantSplit/>')));
  expect(pagesOf(at(''))).toEqual([['T0'], T.slice(1)]);
});

test('a nested header row taller than a page starts on a fresh page and splits there', () => {
  const tall = names('T', 30);
  for (const mode of [15, 14, 11]) {
    const layout = layAll(source(table(row(many('T', 30), HEADER), 3000)), mode);
    expect(pagesOf(layout)).toEqual([[], tall.slice(0, 12), tall.slice(12, 24), tall.slice(24)]);
    expect(pagesOf(layout, 'U').flat()).toEqual(names('U', 4));
  }
  // Nothing precedes the row on the first page, so it splits there and does not move.
  const first = layAll(load(table(row(table(row(many('T', 30), HEADER), 3000) + p('U0')))));
  expect(pagesOf(first)).toEqual([tall.slice(0, 12), tall.slice(12, 24), tall.slice(24)]);
});

test('each leading header row stays whole, and the table still breaks between them', () => {
  const rows = (first: string, second: string) =>
    table(row(p('T0'), first) + row(p('T1') + p('T2'), second) + row(p('T3') + p('T4')), 3000);
  // 24pt are left: T0 and one more line.
  const at = (first: string, second: string) => pagesOf(layAll(source(rows(first, second), 9)));
  expect(at(HEADER, HEADER)).toEqual([['T0'], ['T1', 'T2', 'T3', 'T4']]);
  // A marker below an ordinary row is ignored (§17.4.49), as are rows without one.
  const split = [
    ['T0', 'T1'],
    ['T2', 'T3', 'T4'],
  ];
  expect(at('', HEADER)).toEqual(split);
  expect(at('<w:tblHeader w:val="0"/>', HEADER)).toEqual(split);
  expect(at(HEADER, '')).toEqual(split);
});

test('a row that a merge from a nested header row covers still splits', () => {
  // `w:vMerge` (`CT_VMerge`, §17.4.84) joins the second row to the header row above it.
  const rows = (header: string) =>
    table(
      `<w:tr><w:trPr>${header}</w:trPr>${cell(p('T0'), '<w:vMerge w:val="restart"/>')}${cell(p('T1'))}</w:tr>` +
        `<w:tr>${cell('<w:p/>', '<w:vMerge/>')}${cell(p('T2') + p('T3') + p('T4'))}</w:tr>`,
      3000,
      '',
      2
    );
  const boxes = (header: string) => {
    const layout = layAll(source(rows(header), 9));
    expect(pagesOf(layout)).toEqual([
      ['T0', 'T1', 'T2'],
      ['T3', 'T4'],
    ]);
    return layout.pages.map((_, page) => nestedOn(layout, page).map((t) => t.box));
  };
  expect(boxes(HEADER)).toEqual(boxes(''));
});

test('edits move a nested header row as a fresh layout does', () => {
  let part = source(table(row(many('T', 6), HEADER), 3000), 5);
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache();
  const first = layoutSemanticDocument(part, 0, { ...optionsOf(), session, cache });
  expect(pagesOf(first)).toEqual([T, []]);
  const lead = first.pages[0]!.fragments[0]!;
  if (lead.kind !== 'paragraph') throw new Error('expected a paragraph');
  const { paragraphId } = lead;
  // The first line wraps to two lines, and then back to one.
  const edits: [TreeDocOp, string[][]][] = [
    [{ op: 'insertText', paragraphId, offset: 2, text: ' xxxxxxxxx'.repeat(9) }, [[], T]],
    [{ op: 'deleteText', paragraphId, start: 2, end: 92 }, [T, []]],
  ];
  for (const [index, [op, expected]] of edits.entries()) {
    const edit = applyTreeOp(part, op);
    if (!edit.ok) throw new Error(edit.reason);
    part = edit.part;
    const warm = layoutSemanticDocument(part, index + 1, { ...optionsOf(), session, cache });
    const cold = readOoxmlPart(serializeOoxmlPart(part), {
      name: '/word/document.xml',
      contentType: 'app/xml',
    });
    if (!cold.ok) throw new Error(cold.reason);
    expect(pagesOf(warm)).toEqual(expected);
    expect(warm.pages).toEqual(layoutSemanticDocument(cold.part, 0, optionsOf()).pages);
  }
});
