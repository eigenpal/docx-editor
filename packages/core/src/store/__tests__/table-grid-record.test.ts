// The table grid beside a suggested cell format: `w:tblGrid/w:tblGridChange` (`CT_TblGridChange`,
// ECMA-376 Part 1 §17.13.5.33). A save writes one that repeats the columns of the table while a
// cell holds a `w:tcPrChange` (§17.13.5.36), so rejecting the format changes no column. A read
// takes it away again, so no edit has to keep it in step.

import { describe, expect, test } from 'bun:test';
import {
  canonicalOoxmlFingerprint,
  readOoxmlPart,
  serializeOoxmlPart,
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { serializeOoxmlPartSteps } from '../package/ooxml-serialize-steps.ts';
import { revisionItemsOf } from '../store/review-reads.ts';
import { applyTreeOp, type TreeDocOp } from '../store/tree-ops.ts';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const by = (id: number) => `w:id="${id}" w:author="Ann" w:date="2026-01-01T00:00:00Z"`;
const WIDTH = '<w:tcW w:w="1000" w:type="dxa"/>';
const RED = '<w:shd w:val="clear" w:color="auto" w:fill="FF0000"/>';
/** The properties of a cell with a suggested fill. */
const filled = (id: number) =>
  `${WIDTH}${RED}<w:tcPrChange ${by(id)}><w:tcPr>${WIDTH}</w:tcPr></w:tcPrChange>`;
const row = (name: string, tcPr = WIDTH) =>
  `<w:tr>${[1, 2, 3].map((at) => `<w:tc><w:tcPr>${tcPr}</w:tcPr>${p(name + at)}</w:tc>`).join('')}</w:tr>`;
const columns = (...widths: number[]) =>
  widths.map((width) => `<w:gridCol w:w="${width}"/>`).join('');
const record = (id: number, ...widths: number[]) =>
  `<w:tblGridChange w:id="${id}"><w:tblGrid>${columns(...widths)}</w:tblGrid></w:tblGridChange>`;
const table = (grid: string, ...rows: string[]) =>
  `<w:tbl><w:tblPr/><w:tblGrid>${grid}</w:tblGrid>${rows.join('')}</w:tbl>`;
const THREE = [1000, 1100, 1200] as const;

function loadXml(xml: string): OoxmlPart {
  const read = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'application/xml' });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}
const load = (body: string): OoxmlPart =>
  loadXml(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body>` +
      `${p('before')}${body}${p('after')}<w:sectPr/></w:body></w:document>`
  );

function named(root: OoxmlNode, localName: string): OoxmlElement[] {
  if (root.kind === 'textValue') return [];
  const below = root.children.flatMap((child) => named(child, localName));
  return root.localName === localName ? [root, ...below] : below;
}

const reopened = (part: OoxmlPart): OoxmlPart => loadXml(serializeOoxmlPart(part));

/**
 * The columns of each table as a save writes them, and those of its record, as
 * `1000 1100 | 1000 1100`. The file must open as the document it was saved from.
 */
function grids(part: OoxmlPart): string[] {
  const saved = serializeOoxmlPart(part);
  expect(canonicalOoxmlFingerprint(loadXml(saved))).toBe(canonicalOoxmlFingerprint(part));
  return [...saved.matchAll(/<w:tblGrid>(.*?)<\/w:tblGrid>(?!<\/w:tblGridChange>)/gs)].map(
    ([, grid]) => {
      // The schema puts the one record after the columns.
      const [, live, former] =
        /^((?:<w:gridCol [^>]*>)+)(?:<w:tblGridChange w:id="\d+"><w:tblGrid>(.*)<\/w:tblGrid><\/w:tblGridChange>)?$/s.exec(
          grid!
        )!;
      const widths = (columns: string) =>
        [...columns.matchAll(/ w:w="(\d+)"/g)].map(([, width]) => width).join(' ');
      return former === undefined ? widths(live!) : `${widths(live!)} | ${widths(former)}`;
    }
  );
}

function apply(part: OoxmlPart, op: TreeDocOp): OoxmlPart {
  const result = applyTreeOp(part, op);
  if (!result.ok) throw new Error(`${op.op}: ${result.reason}`);
  return result.part;
}

const ids = (part: OoxmlPart, name: string, at = 0) =>
  named(named(part.root, 'tbl')[at]!, name).map((node) => node.id);
const paragraphOf = (part: OoxmlPart, text: string) =>
  named(part.root, 'p').find((node) => JSON.stringify(node).includes(`"${text}"`))!.id;

const EDITS: readonly [string, (part: OoxmlPart) => TreeDocOp, string][] = [
  [
    'an inserted column',
    (part) => ({
      op: 'insertTableColumn',
      tableId: ids(part, 'tbl')[0]!,
      gridColumnId: ids(part, 'gridCol')[0]!,
      where: 'right',
    }),
    '1000 1000 1100 1200',
  ],
  [
    'a deleted column',
    (part) => ({
      op: 'deleteTableColumn',
      tableId: ids(part, 'tbl')[0]!,
      gridColumnId: ids(part, 'gridCol')[1]!,
    }),
    '1000 1200',
  ],
  [
    'a moved column',
    (part) => ({
      op: 'moveTableColumns',
      tableId: ids(part, 'tbl')[0]!,
      gridColumnIds: [ids(part, 'gridCol')[2]!],
      beforeGridColumnId: ids(part, 'gridCol')[0]!,
    }),
    '1200 1000 1100',
  ],
  [
    'a dragged divider',
    (part) => ({
      op: 'setTableColumnWidths',
      tableId: ids(part, 'tbl')[0]!,
      leftGridColumnId: ids(part, 'gridCol')[0]!,
      rightGridColumnId: ids(part, 'gridCol')[1]!,
      leftWidthTwips: 700,
      rightWidthTwips: 1400,
    }),
    '700 1400 1200',
  ],
  [
    'a dragged right edge',
    (part) => ({
      op: 'setTableRightEdgeWidth',
      tableId: ids(part, 'tbl')[0]!,
      gridColumnId: ids(part, 'gridCol')[2]!,
      columnWidthTwips: 900,
      tableWidthTwips: 3000,
    }),
    '1000 1100 900',
  ],
  [
    'column widths',
    (part) => ({
      op: 'setTableProperties',
      tableId: ids(part, 'tbl')[0]!,
      columnWidthsTwips: [800, 900, 1000],
    }),
    '800 900 1000',
  ],
  [
    'a split cell',
    (part) => ({
      op: 'splitTableCell',
      tableId: ids(part, 'tbl')[0]!,
      cellId: ids(part, 'tc')[0]!,
      rows: 1,
      columns: 2,
    }),
    '500 500 1100 1200',
  ],
];

const GRID = columns(...THREE);
const REPEATED = GRID + record(9, ...THREE);
const PLAIN = THREE.join(' ');
const SAME = `${PLAIN} | ${PLAIN}`;
const FORMATTED = [row('a'), row('b', filled(5))] as const;

describe('the record that a save writes', () => {
  test('comes with a suggested cell format, and is not in the document', () => {
    const part = load(table(GRID, ...FORMATTED));
    expect(grids(part)).toEqual([SAME]);
    const again = reopened(part);
    expect(named(again.root, 'tblGridChange')).toEqual([]);
    expect(revisionItemsOf(again)).toHaveLength(revisionItemsOf(part).length);
    expect(serializeOoxmlPart(again)).toBe(serializeOoxmlPart(part));
  });

  test('takes the revision id of the first cell format', () => {
    const saved = serializeOoxmlPart(
      load(table(GRID, row('a'), row('b', filled(5)), row('c', filled(6))))
    );
    expect(saved).toContain('<w:tblGridChange w:id="5">');
  });

  test('keeps every attribute of a column', () => {
    const wide = '<w:gridCol w:w="1000" w:customWidth="1"/><w:gridCol/><w:gridCol w:w="1200"/>';
    const [live, former] = serializeOoxmlPart(load(table(wide, ...FORMATTED)))
      .match(/(?:<w:gridCol[^>]*>){3}/g)!
      .map(String);
    expect(former).toBe(live!);
  });

  for (const [name, body] of [
    ['no suggested format', table(GRID, row('a'), row('b'))],
    [
      'suggested rows only',
      table(GRID, row('a'), row('b').replace('<w:tr>', `<w:tr><w:trPr><w:ins ${by(4)}/></w:trPr>`)),
    ],
    ['a width change', table(GRID, row('b', filled(5).replace(/(<w:tcPr>.*)1000/, '$1900')))],
    [
      'a span change',
      table(GRID, row('b', filled(5).replace('<w:tcPr>', '<w:tcPr><w:gridSpan w:val="2"/>'))),
    ],
    [
      'a merge change',
      table(GRID, row('b', filled(5).replace('</w:tcPr>', '<w:vMerge/></w:tcPr>'))),
    ],
    [
      'a row change',
      table(
        GRID,
        row('b', filled(5)).replace(
          '<w:tr>',
          `<w:tr><w:trPr><w:trPrChange ${by(4)}><w:trPr/></w:trPrChange></w:trPr>`
        )
      ),
    ],
    [
      'a row exception change',
      table(
        GRID,
        row('b', filled(5)).replace(
          '<w:tr>',
          `<w:tr><w:tblPrEx><w:tblPrExChange ${by(4)}><w:tblPrEx/></w:tblPrExChange></w:tblPrEx>`
        )
      ),
    ],
    [
      'a table change',
      table(GRID, row('b', filled(5))).replace(
        '<w:tblPr/>',
        `<w:tblPr><w:tblPrChange ${by(4)}><w:tblPr/></w:tblPrChange></w:tblPr>`
      ),
    ],
  ] as const) {
    test(`does not come with ${name}`, () => {
      expect(grids(load(body))).toEqual([PLAIN]);
    });

    test(`that a file already has with ${name} stays`, () => {
      const part = load(body.replace(GRID, REPEATED));
      expect(grids(part)).toEqual([SAME]);
      expect(named(part.root, 'tblGridChange')).toHaveLength(1);
      expect(serializeOoxmlPart(part)).toContain('<w:tblGridChange w:id="9">');
    });
  }

  for (const [name, grid, former = grid] of [
    ['a column with content of another tool', `${GRID}<w:gridCol><x:y xmlns:x="u"/></w:gridCol>`],
    ['content of another tool beside the columns', `${GRID}<x:y xmlns:x="u"/>`, GRID],
    [
      'more attributes than a column has',
      `<w:gridCol w:w="1"${Array.from({ length: 20 }, (_, at) => ` w:a${at}="1"`).join('')}/>`,
    ],
  ] as const)
    test(`does not come for ${name}, and one that a file has stays`, () => {
      const plain = load(table(grid, ...FORMATTED));
      expect(serializeOoxmlPart(plain)).not.toContain('tblGridChange');
      const own = `<w:tblGridChange w:id="9"><w:tblGrid>${former}</w:tblGrid></w:tblGridChange>`;
      const part = load(table(grid + own, ...FORMATTED));
      expect(named(part.root, 'tblGridChange')).toHaveLength(1);
      expect(serializeOoxmlPart(part)).toContain('<w:tblGridChange w:id="9">');
    });

  test('that a file has stays beside a format without a revision id', () => {
    const part = load(table(REPEATED, row('b', filled(5).replace('w:id="5" ', ''))));
    expect(named(part.root, 'tblGridChange')).toHaveLength(1);
    expect(serializeOoxmlPart(part)).toContain('<w:tblGridChange w:id="9">');
  });

  test('of other columns stays a suggestion of its own', () => {
    const part = load(table(GRID + record(9, 3300), ...FORMATTED));
    expect(named(part.root, 'tblGridChange')).toHaveLength(1);
    expect(grids(part)).toEqual([`${PLAIN} | 3300`]);
  });

  test('comes for the cells and rows inside content controls', () => {
    const control = (content: string) =>
      `<w:sdt><w:sdtPr/><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
    const cell = `<w:tc><w:tcPr>${filled(5)}</w:tcPr>${p('b1')}</w:tc>`;
    expect(grids(load(table(GRID, row('a'), control(row('b', filled(5))))))).toEqual([SAME]);
    expect(grids(load(table(GRID, `<w:tr>${control(cell)}</w:tr>`)))).toEqual([SAME]);
  });

  test('follows what is suggested in a misplaced row inside another row', () => {
    const around = (inner: string) =>
      `<w:tr><w:tc><w:tcPr>${WIDTH}</w:tcPr>${p('a')}</w:tc>` +
      `<w:sdt><w:sdtPr/><w:sdtContent>${inner}</w:sdtContent></w:sdt></w:tr>`;
    const change = `<w:trPr><w:trPrChange ${by(6)}><w:trPr/></w:trPrChange></w:trPr>`;
    const changed = row('c').replace('<w:tr>', `<w:tr>${change}`);
    expect(grids(load(table(REPEATED, around(row('b', filled(5))))))).toEqual([SAME]);
    expect(grids(load(table(GRID, ...FORMATTED, around(changed))))).toEqual([PLAIN]);
    for (const inner of [row('b', filled(5)), changed]) {
      const part = load(table(GRID, ...FORMATTED, around(inner)));
      const steps = serializeOoxmlPartSteps(loadXml(serializeOoxmlPart(part)));
      let step = steps.next();
      while (!step.done) step = steps.next();
      expect(new TextDecoder().decode(step.value)).toBe(serializeOoxmlPart(part));
    }
  });

  test('comes for the table that holds the format, not for one around it or in it', () => {
    const nested = (outer: string, inner: string) =>
      `<w:tbl><w:tblPr/><w:tblGrid>${columns(5000)}</w:tblGrid><w:tr><w:tc><w:tcPr>${outer}</w:tcPr>` +
      `${table(GRID, row('b', inner))}${p('')}</w:tc></w:tr></w:tbl>`;
    const wide = (id: number) => filled(id).replaceAll('1000', '5000');
    expect(grids(load(nested('', filled(5))))).toEqual(['5000', SAME]);
    expect(grids(load(nested(wide(5), WIDTH)))).toEqual(['5000 | 5000', PLAIN]);
    expect(grids(load(nested(wide(5), filled(6))))).toEqual(['5000 | 5000', SAME]);
  });

  test('does not come for a table without columns', () => {
    const saved = (grid: string) => serializeOoxmlPart(load(table(grid, ...FORMATTED)));
    expect(saved('')).not.toContain('tblGridChange');
    const part = load(table('', ...FORMATTED).replace('<w:tblGrid></w:tblGrid>', ''));
    expect(serializeOoxmlPart(part)).not.toContain('tblGrid');
  });
});

describe('a direct change of the columns', () => {
  for (const [name, op, expected] of EDITS) {
    test(`${name}: the record repeats the new grid`, () => {
      for (const grid of [GRID, REPEATED]) {
        const part = load(table(grid, ...FORMATTED));
        expect(grids(apply(part, op(part)))).toEqual([`${expected} | ${expected}`]);
      }
    });

    test(`${name}: a record of other columns stays`, () => {
      const part = load(table(GRID + record(9, 3300), ...FORMATTED));
      expect(grids(apply(part, op(part)))).toEqual([`${expected} | 3300`]);
    });
  }
});

describe('a table that becomes two tables, or one', () => {
  const last = (part: OoxmlPart, at = 0) => ids(part, 'tr', at).at(-1)!;
  const moveOut = (part: OoxmlPart): TreeDocOp => ({
    op: 'moveTableRowsOut',
    tableId: ids(part, 'tbl')[0]!,
    rowIds: [last(part)],
    direction: 'down',
  });
  const breakBefore = (part: OoxmlPart): TreeDocOp => ({
    op: 'insertPageBreak',
    paragraphId: paragraphOf(part, 'b1'),
    offset: 0,
    ownParagraph: true,
  });
  for (const [name, op] of [
    ['rows dragged out', moveOut],
    ['a page break between rows', breakBefore],
  ] as const) {
    test(`${name}: a record goes along with a suggested format`, () => {
      const part = load(table(REPEATED, row('a', filled(4)), row('b', filled(5))));
      expect(grids(apply(part, op(part)))).toEqual([SAME, SAME]);
    });

    test(`${name}: rows without a suggested format get none`, () => {
      const part = load(table(REPEATED, row('a', filled(4)), row('b')));
      expect(grids(apply(part, op(part)))).toEqual([SAME, PLAIN]);
    });

    test(`${name}: a record of other columns goes along`, () => {
      const part = load(table(GRID + record(9, 3300), row('a'), row('b')));
      expect(grids(apply(part, op(part)))).toEqual([`${PLAIN} | 3300`, `${PLAIN} | 3300`]);
    });
  }

  for (const [name, first, second] of [
    ['the first', filled(4), WIDTH],
    ['the second', WIDTH, filled(5)],
    ['each', filled(4), filled(5)],
  ] as const)
    test(`joined tables get one record for the format of ${name}`, () => {
      const part = load(table(GRID, row('a', first)) + p('') + table(GRID, row('b', second)));
      const between = named(part.root, 'body')[0]!.children.filter(
        (node) => node.kind === 'paragraph'
      )[1]!;
      expect(grids(apply(part, { op: 'joinIntoTable', paragraphId: between.id }))).toEqual([SAME]);
    });
});
