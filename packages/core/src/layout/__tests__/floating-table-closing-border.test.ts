// The closing rule of a text-anchored floating table (`w:tblpPr`, CT_TblPPr, ECMA-376 Part 1
// §17.4.57) that breaks between rows. The page is 200 pt wide without margins, and each paragraph
// is one exact 12 pt line. `w:tblpY` 1 starts the table 0.05 pt down. A row's own bottom rule
// (`w:tcBorders`, CT_TcBorders, §17.4.66) sits above the next row, or closes the page below it.
import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';
import { readTableStructure } from '../semantic-table.ts';
import { measureRowHeight, type TableFlowDeps } from '../semantic-table-layout.ts';
import { closingEdgePt, prepareTerminalBorderPlan } from '../table-terminal-border-plan.ts';
import { squareWrapZone } from './float-over-table-harness.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const measurer = createFixedMeasurer(5, 12);
const paragraph = (text: string) =>
  `<w:p><w:pPr><w:widowControl w:val="0"/><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const NAMES = ['One', 'Two', 'Three', 'Four', 'Five', 'Six'];

interface TableOptions {
  /** `w:vertAnchor`, or `null` for a table without `w:tblpPr`. */
  readonly anchor?: string | null;
  /** Bottom rule of each cell in eighths of a point; 0 leaves it out. */
  readonly size?: number;
  /** `w:trHeight` (CT_Height, §17.4.80) with the `atLeast` rule, in points; 0 leaves it out. */
  readonly minimum?: number;
  readonly header?: boolean;
  /** Adds a second column that merges the first two rows. */
  readonly merged?: boolean;
}

const float = (anchor: string | null) =>
  anchor === null
    ? ''
    : `<w:tblpPr w:vertAnchor="${anchor}" w:horzAnchor="text" w:tblpX="1" w:tblpY="1"/><w:tblOverlap w:val="never"/>`;
const wrap = (properties: string, columns: readonly number[], rows: string) =>
  `<w:tbl><w:tblPr>${properties}<w:tblW w:w="4000" w:type="dxa"/><w:tblLayout w:type="fixed"/>` +
  `<w:tblCellMar>${['top', 'left', 'bottom', 'right'].map((side) => `<w:${side} w:w="0" w:type="dxa"/>`).join('')}</w:tblCellMar></w:tblPr>` +
  `<w:tblGrid>${columns.map((width) => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>${rows}</w:tbl>`;

function table({
  anchor = 'text',
  size = 8,
  minimum = 20,
  header = false,
  merged = false,
}: TableOptions = {}) {
  const columns = merged ? [2000, 2000] : [4000];
  const rule = size
    ? `<w:tcBorders><w:bottom w:val="single" w:sz="${size}" w:space="0" w:color="auto"/></w:tcBorders>`
    : '';
  const rows = NAMES.map((name, index) => {
    const height = minimum ? `<w:trHeight w:val="${minimum * 20}" w:hRule="atLeast"/>` : '';
    const merge =
      index === 0
        ? '<w:vMerge w:val="restart"/>'
        : index === 1
          ? '<w:vMerge w:val="continue"/>'
          : '';
    const cells = columns.map(
      (width, column) =>
        `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${column ? merge : ''}${rule}</w:tcPr>${paragraph(column ? 'Side' : name)}</w:tc>`
    );
    return `<w:tr><w:trPr>${height}${header && index === 0 ? '<w:tblHeader/>' : ''}</w:trPr>${cells.join('')}</w:tr>`;
  });
  return wrap(float(anchor), columns, rows.join(''));
}

function parse(body: string) {
  const parsed = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.part;
}

/** Table rows on each page that holds some; checks that a repeated layout agrees. */
function rowsPerPage(source: string, height: number): number[] {
  const part = parse(source + paragraph('Anchor'));
  const options = {
    measurer,
    compatibilityMode: 15,
    geometry: { width: 200, height, margin: { top: 0, right: 0, bottom: 0, left: 0 } },
  };
  const session = createLayoutSession();
  const layout = layoutSemanticDocument(part, 0, { ...options, session });
  expect(layoutSemanticDocument(part, 0, { ...options, session }).pages).toEqual(layout.pages);
  return layout.pages
    .map((page) =>
      page.fragments.reduce((sum, f) => sum + (f.kind === 'table' ? f.rows.length : 0), 0)
    )
    .filter((count) => count > 0);
}

// `Three` ends at 62.05pt: 0.05 + 20 + 21 + 21. Its own 1pt rule needs 63.05pt.
test('a row of a broken floating table moves when its closing border does not fit', () => {
  expect(rowsPerPage(table(), 62.5)).toEqual([2, 2, 2]);
  // The rows break where they break in an ordinary table.
  expect(rowsPerPage(table({ anchor: null }), 62.5)).toEqual([2, 2, 2]);
});

test('merged cells in earlier rows do not hide the closing border', () => {
  expect(rowsPerPage(table({ merged: true }), 62.5)[0]).toBe(2);
});

test('a row of a broken floating table stays when its closing border fits', () => {
  expect(rowsPerPage(table(), 63.5)[0]).toBe(3);
  // `Three` with a 0.25pt rule ends at 60.55pt and needs 60.8pt.
  expect(rowsPerPage(table({ size: 2 }), 61)[0]).toBe(3);
  // Without a rule it ends at 60.05pt.
  expect(rowsPerPage(table({ size: 0 }), 60.5)[0]).toBe(3);
});

test('a row without a minimum height reserves its closing border too', () => {
  // `Four` ends at 51.05pt: 0.05 + 12 + 13 + 13 + 13. Its rule needs 52.05pt.
  expect(rowsPerPage(table({ minimum: 0 }), 51.5)[0]).toBe(3);
  expect(rowsPerPage(table({ minimum: 0 }), 52.5)[0]).toBe(4);
});

test('a floating row stays when the next row opens below it', () => {
  // Rows share 0.5pt inside rules. The table closes with a 15pt double rule.
  const borders =
    '<w:tblBorders><w:top w:val="single" w:sz="4"/><w:bottom w:val="double" w:sz="40"/>' +
    '<w:insideH w:val="single" w:sz="4"/></w:tblBorders>';
  const row = (...lines: string[]) => `<w:tr><w:tc>${lines.map(paragraph).join('')}</w:tc></w:tr>`;
  const rows = row('One') + row('Two') + row('Three', 'More') + row('Four');
  // `w:tblBorders` follows `w:tblW` in CT_TblPr, before `w:tblLayout`.
  const source = wrap(float('text'), [4000], rows).replace(
    '<w:tblLayout',
    `${borders}<w:tblLayout`
  );
  // `Two` ends at 25.05pt. 11.95pt cannot open `Three`, so `Two` needs the 15pt rule and moves.
  expect(rowsPerPage(source, 37)[0]).toBe(1);
  // 13.95pt holds the first line of `Three`, so `Two` does not end the page.
  expect(rowsPerPage(source, 39)[0]).toBe(3);
});

test('the first body row stays with its header row', () => {
  // `Two` ends at 41.05pt and its rule needs 42.05pt. The opening never moves alone.
  expect(rowsPerPage(table({ header: true }), 41.5)[0]).toBe(2);
});

/** The closing room row `index` asks for when it ends 0.5pt above the page bottom. */
function closing(options: TableOptions, index: number, extra: Partial<TableFlowDeps> = {}) {
  const part = parse(table(options));
  const body = part.root.children.find((n) => n.kind !== 'textValue' && n.localName === 'body')!;
  if (body.kind === 'textValue') throw new Error('body');
  const node = body.children.find((n) => n.kind === 'table')!;
  const structure = readTableStructure(node, 200, 0, undefined, 'all-markup', undefined, 15)!;
  let spent = 0;
  const spend = () => {
    spent++;
  };
  const deps: TableFlowDeps = {
    measurer,
    producer: 'test',
    compatibilityMode: 15,
    tocLinkStyleRanges: undefined,
    nextLineId: () => `live-${spent++}`,
    collectAnchoredDrawings: spend,
    onCellBreakKey: spend,
    ...extra,
  };
  const row = structure.rows[index]!;
  // Measured apart from the live sinks, so `spent` counts the closing check alone.
  const natural = measureRowHeight(row, structure.columnWidthsPt, 0, 0, {
    measurer,
    producer: 'test',
    compatibilityMode: 15,
    tocLinkStyleRanges: undefined,
    nextLineId: () => 'natural',
  });
  const bottom = natural + 0.5;
  const at = { structure, row, left: 0, top: 0, bottom, deps };
  const edge = closingEdgePt(at, natural, undefined, deps, () => natural);
  const plan = prepareTerminalBorderPlan(structure, row, 0, 0, bottom + 20, deps);
  return { edge, plan, spent };
}

test('only later rows of a text-anchored table reserve the closing border', () => {
  expect(closing({}, 2).edge).toBeGreaterThan(0.5);
  // The first body row belongs to the opening, also below a header row.
  expect(closing({}, 0).edge).toBe(0);
  expect(closing({ header: true }, 0).edge).toBe(0);
  expect(closing({ header: true }, 1).edge).toBe(0);
  expect(closing({ header: true }, 2).edge).toBeGreaterThan(0.5);
  // A page- or margin-positioned table fills its band without a closing rule.
  expect(closing({ anchor: 'page' }, 2).edge).toBe(0);
  expect(closing({ anchor: 'margin' }, 2).edge).toBe(0);
});

test('the check only reads, and wrapping objects on the page still turn it off', () => {
  const { plan, spent } = closing({}, 2);
  expect(spent).toBe(0);
  // A floating table never takes the terminal layout of an ordinary table.
  expect(plan).toBeUndefined();
  const zone = squareWrapZone({
    anchorParagraphId: 'other',
    top: 0,
    left: 0,
    width: 20,
    height: 20,
    contentWidth: 200,
  });
  expect(closing({}, 2, { pageExclusionZones: () => [zone] }).edge).toBe(0);
});
