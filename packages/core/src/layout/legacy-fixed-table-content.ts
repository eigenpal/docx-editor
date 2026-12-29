import { WML_NAMESPACE_URI, type OoxmlElement, type OoxmlNode } from '@docx-editor.dev/core/store';
import { sameOoxmlProperty } from '../store/package/ooxml-property-content.ts';
import type { SemanticTableCell, SemanticTableRow } from './semantic-table.ts';
import { readBorderSide, reservedStrokePt, type TableBorderBox } from './table-borders.ts';
import { legacyOuterHalfPt } from './legacy-table-border-insets.ts';
import { cellContentInsets } from './table-cell-geometry.ts';
import { cellSpacingGeometry, separatesBorders } from './table-cell-spacing.ts';
import { withSpacingFrame } from './table-spacing-frame.ts';
import { outerBandPt } from './table-spacing-band.ts';
import type { SideRuleTableShape } from './legacy-table-side-rules.ts';
import { hasSupportedLegacyTableMargins } from './legacy-table-margins.ts';
import { readTableIndentPt } from './table-widths.ts';
import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import { rowAlignment, trailingPlacementInsetPt } from './legacy-row-placement.ts';
import { noteTableStructureWalk } from './table-structure-walks.ts';

const VERTICAL_SIDES: ReadonlySet<string> = new Set(['top', 'bottom']);

/** Row exception properties a legacy table that places its rows alone resolves. */
const PLACED_EXCEPTIONS: ReadonlySet<string> = new Set([
  'tblW',
  'jc',
  'tblInd',
  'tblBorders',
  'tblLayout',
  'tblCellMar',
]);

/** Property revision records: they keep an earlier state, which the table no longer lays out. */
const REVISION_RECORDS: ReadonlySet<string> = new Set([
  'tblPrChange',
  'tblPrExChange',
  'trPrChange',
  'tcPrChange',
]);

/** Whether a row exception states the same markup as the table's own property of that name. */
function repeatsTableProperty(property: OoxmlElement, tableProperties?: OoxmlNode): boolean {
  if (
    property.namespaceUri !== WML_NAMESPACE_URI ||
    !tableProperties ||
    tableProperties.kind === 'textValue'
  )
    return false;
  const own = tableProperties.children.filter(
    (child) =>
      child.kind !== 'textValue' &&
      child.namespaceUri === WML_NAMESPACE_URI &&
      child.localName === property.localName
  );
  return own.length === 1 && sameOoxmlProperty(own[0]!, property);
}

/** The narrowest outer cell margins of a left-to-right table, in points. */
interface EdgeMarginsPt {
  readonly left: number;
  readonly right: number;
}

/**
 * ECMA-376 Part 1 §17.4.60 w:tblPrEx (CT_TblPrEx) can override w:tblBorders
 * (§17.4.39, CT_TblBorders) for one row. Horizontal rules and cleared vertical
 * rules (CT_Border, §§17.4.36, 17.4.13, 17.4.24, ST_Border §17.18.2)
 * add no width to a shared grid. A visible stroke can also fit when
 * every cell margin covers its inner half. An outer stroke needs only
 * the margin on its own side, when `edgeMarginsPt` states it.
 */
function fitsSharedMargins(
  property: OoxmlElement,
  marginPt = 0,
  edgeMarginsPt?: EdgeMarginsPt
): boolean {
  if (property.localName !== 'tblBorders' || property.namespaceUri !== WML_NAMESPACE_URI)
    return false;
  return property.children.every((side) => {
    if (side.kind === 'textValue') return true;
    if (side.namespaceUri !== WML_NAMESPACE_URI) return false;
    if (['top', 'bottom', 'insideH'].includes(side.localName)) return true;
    if (!['start', 'end', 'left', 'right', 'insideV'].includes(side.localName)) return false;
    const value = side.attributes.find(
      (attr) => attr.namespaceUri === WML_NAMESPACE_URI && attr.localName === 'val'
    )?.value;
    if (value === 'none' || value === 'nil') return true;
    const name = side.localName;
    const limitPt =
      name === 'insideV'
        ? marginPt
        : (edgeMarginsPt?.[name === 'left' || name === 'start' ? 'left' : 'right'] ?? marginPt);
    if (value !== 'single' && value !== 'thick') return false;
    const edge = readBorderSide(side);
    if (edge.state !== 'edge') return false;
    const band = outerBandPt(edge);
    // A hairline that reserves no width fits like a cleared rule.
    return band === 0 || (limitPt > 0 && band / 2 <= limitPt);
  });
}

/**
 * Row exceptions or grid offsets whose geometry the structure reader does not resolve.
 * An exception that repeats the table's own property changes nothing, and a property
 * revision record keeps only an earlier state, so neither counts.
 * `placedRows`: the table places its rows one by one (`legacy-row-placement.ts`), which
 * resolves a row's own alignment and margins. Width and layout exceptions leave the rows where
 * they are, the first row's indent is the table's (`tableIndentNode`) and a later row's is
 * ignored, and border exceptions draw beside their row.
 * `sharedMarginPt`: a merged cell shares the grid, so rows can also change their side margins.
 * `edgeMarginsPt`: only the outer side rules of a row can change, within these margins.
 */
export function hasUnsupportedRowGeometry(
  table: OoxmlElement,
  {
    allowGridSkips = false,
    placedRows = false,
    sharedGrid = false,
    sharedMarginPt,
    edgeMarginsPt,
  }: {
    allowGridSkips?: boolean;
    placedRows?: boolean;
    sharedGrid?: boolean;
    sharedMarginPt?: number;
    edgeMarginsPt?: EdgeMarginsPt;
  } = {}
): boolean {
  const { overBudget, tableProperties, exceptions, skips } = rowGeometryOf(table);
  if (overBudget) return true;
  // ECMA-376 Part 1 §17.4.41 w:tblCellMar (CT_TblCellMar) in w:tblPrEx
  // (§17.4.60, CT_TblPrEx) sets margins for one row. A table with a
  // shared origin applies those margins inside its grid.
  for (const node of exceptions) {
    if (
      node.children.some(
        (child) =>
          child.kind !== 'textValue' &&
          !(placedRows && PLACED_EXCEPTIONS.has(child.localName)) &&
          !(
            sharedGrid &&
            node.namespaceUri === WML_NAMESPACE_URI &&
            fitsSharedMargins(child, sharedMarginPt, edgeMarginsPt)
          ) &&
          !repeatsTableProperty(child, tableProperties) &&
          (['tblW', 'jc', 'tblCellSpacing', 'tblInd', 'tblBorders', 'tblLayout'].includes(
            child.localName
          ) ||
            (child.localName === 'tblCellMar' &&
              !(
                sharedMarginPt !== undefined &&
                node.namespaceUri === WML_NAMESPACE_URI &&
                child.namespaceUri === WML_NAMESPACE_URI
              ) &&
              child.children.some(
                (side) => side.kind !== 'textValue' && !VERTICAL_SIDES.has(side.localName)
              )))
      )
    )
      return true;
  }
  for (const node of skips) {
    const value = node.attributes.find((attr) => attr.localName === 'val');
    if (
      node.namespaceUri !== WML_NAMESPACE_URI ||
      value?.namespaceUri !== WML_NAMESPACE_URI ||
      (value.value !== '0' && !(allowGridSkips && /^\d{1,4}$/.test(value.value)))
    )
      return true;
  }
  return false;
}

/** The row exceptions and grid skips of a w:tbl (CT_Tbl, ECMA-376 Part 1 §17.4.37). */
interface RowGeometry {
  /** The walk passed its node budget: the table counts as unsupported. */
  readonly overBudget: boolean;
  readonly tableProperties: OoxmlNode | undefined;
  /** Every w:tblPrEx (CT_TblPrEx, §17.4.60) outside cells, paragraphs and nested tables. */
  readonly exceptions: readonly OoxmlElement[];
  /** Every w:gridBefore (§17.4.15) and w:gridAfter (§17.4.14), both CT_DecimalNumber. */
  readonly skips: readonly OoxmlElement[];
}

// Several option sets share a read of one immutable table. An edit replaces
// the table node, so a change in any row starts a fresh read.
const rowGeometries = new WeakMap<OoxmlElement, RowGeometry>();

/**
 * One walk over the row properties of `table`. Each option set of
 * {@link hasUnsupportedRowGeometry} then checks only the nodes this walk keeps.
 */
function rowGeometryOf(table: OoxmlElement): RowGeometry {
  const known = rowGeometries.get(table);
  if (known) return known;
  noteTableStructureWalk('row-geometry');
  const tableProperties = table.children.find(
    (child) =>
      child.kind !== 'textValue' &&
      child.namespaceUri === WML_NAMESPACE_URI &&
      child.localName === 'tblPr'
  );
  const exceptions: OoxmlElement[] = [];
  const skips: OoxmlElement[] = [];
  let overBudget = false;
  const pending = [...table.children];
  let visited = 0;
  while (pending.length > 0) {
    if (++visited > 100_000) {
      overBudget = true;
      break;
    }
    const node = pending.pop()!;
    if (node.kind === 'textValue' || node.kind === 'paragraph' || node.kind === 'table') continue;
    // Row properties live outside cells. Do not spend the row scan budget
    // on w:tcPr (CT_TcPr, ECMA-376 Part 1 §17.4.69) in a large table.
    if (
      node.namespaceUri === WML_NAMESPACE_URI &&
      (node.localName === 'tcPr' || REVISION_RECORDS.has(node.localName))
    )
      continue;
    if (node.localName === 'tblPrEx') exceptions.push(node);
    if (node.localName === 'gridBefore' || node.localName === 'gridAfter') skips.push(node);
    for (const child of node.children) pending.push(child);
  }
  const geometry = { overBudget, tableProperties, exceptions, skips };
  rowGeometries.set(table, geometry);
  return geometry;
}

/**
 * Where a collapsed legacy table with an absolute or automatic width puts its grid: the offset
 * from its aligned place that moves the content edge of its aligned outer cell onto the text
 * edge, or `undefined` to keep the outer edge there.
 *
 * Fixed and AutoFit layouts behave alike for a `dxa` width; a fixed table also takes it with an
 * `auto` width. A trailing alignment (right in a left-to-right
 * table, left in a right-to-left one) always aligns the content. A leading alignment aligns
 * the content when an indent is stated (`w:tblInd`, 17.4.50), directly or by a table style.
 * Without a stated indent, a table with an automatic width, with cell spacing, or laid out
 * right to left aligns the content when a table style applies; any other table puts its outer
 * edge on the text edge.
 * In a text box, only a leading alignment takes the rule, and it always aligns the content.
 *
 * A table with cell spacing aligns the content of its aligned outer cell the same way, so its
 * frame reaches past the text edge by the spacing gap, the frame rule and the cell inset.
 * Rows that skip grid columns (`w:gridBefore`, `w:gridAfter`) follow the grid; the aligned
 * cell is the first one on the aligned grid edge, and every cell there must agree.
 */
export function legacyFixedTableContentOffset(
  table: OoxmlElement,
  propertyNodes: readonly OoxmlElement[],
  rows: readonly SemanticTableRow[],
  shape: SideRuleTableShape,
  /** A table style applies: a named one, or the document's default table style. */
  styled: boolean,
  /** The table's outer and inside borders, which place the cells of a spaced table. */
  tableBorders?: TableBorderBox
): number | undefined {
  const spaced = separatesBorders(shape);
  // A left-to-right table without cell spacing outside a text box places its rows alone.
  const placed = !spaced && !shape.bidiVisual && !shape.textBox;
  if (
    !hasCompatibilityRule(shape.compatibilityMode, 'fixedTableContentEdgeOrigin') ||
    shape.depth !== 0 ||
    shape.floating ||
    (spaced && (!tableBorders || shape.bidiVisual || shape.textBox)) ||
    (shape.alignment !== 'left' && shape.alignment !== 'right') ||
    // AutoFit takes it with an absolute width only; captured controls cover no other. A
    // spaced table takes it with an automatic or a percentage width too.
    !(
      shape.widthType === 'dxa' ||
      ((shape.layoutFixed || spaced) && shape.widthType === 'auto') ||
      (spaced && shape.widthType === 'pct')
    ) ||
    // In a text box only a leading alignment aligns the content; a trailing one keeps the
    // outer edge on the trailing text edge.
    (shape.textBox && shape.alignment !== 'left') ||
    !hasSupportedLegacyTableMargins(table, propertyNodes) ||
    hasUnsupportedRowGeometry(table, {
      allowGridSkips: !shape.bidiVisual,
      placedRows: placed,
    })
  )
    return undefined;
  const leadingAlignment = shape.alignment === 'left';
  let indentStated = false;
  // Invalid indentation is not evidence for moving the grid outside its old origin.
  const direct = table.children.find(
    (node) => node.kind !== 'textValue' && node.localName === 'tblPr'
  );
  for (const props of direct && direct.kind !== 'textValue'
    ? [...propertyNodes, direct]
    : propertyNodes) {
    for (const node of props.children) {
      if (node.kind === 'textValue' || node.localName !== 'tblInd') continue;
      indentStated = true;
      const types = node.attributes.filter((attr) => attr.localName === 'type');
      const widths = node.attributes.filter((attr) => attr.localName === 'w');
      if (
        node.namespaceUri !== WML_NAMESPACE_URI ||
        types.length > 1 ||
        widths.length !== 1 ||
        widths[0]!.namespaceUri !== WML_NAMESPACE_URI ||
        (types[0] && (types[0].namespaceUri !== WML_NAMESPACE_URI || types[0].value !== 'dxa')) ||
        readTableIndentPt(node, 31_680 / 20) === undefined
      )
        return undefined;
    }
  }
  // A table style alone aligns no content of an unspaced left-to-right table with an absolute
  // width: a styled table whose style chain states no indent keeps its outer edge on the text
  // edge, with table-level, style and cell margins alike. The other shapes keep the style rule.
  const styleAligns = styled && !(shape.widthType === 'dxa' && !spaced && !shape.bidiVisual);
  if (leadingAlignment && !indentStated && !styleAligns && !shape.textBox) {
    // A spaced table keeps its outer edge at the text edge, less half its leading frame rule.
    const half = spaced ? outerBandPt(tableBorders!.left) / 2 : 0;
    return half > 0 ? -half : undefined;
  }
  // The aligned visual edge: a leading alignment is the right edge of a right-to-left table.
  const side = leadingAlignment === shape.bidiVisual ? 'right' : 'left';
  // Rows keep document order with visual grid columns: a right-to-left row lists its visually
  // rightmost cell first.
  const visualLeft = (row: SemanticTableRow) =>
    shape.bidiVisual ? row.cells.at(-1) : row.cells[0];
  const visualRight = (row: SemanticTableRow) =>
    shape.bidiVisual ? row.cells[0] : row.cells.at(-1);
  const columns = shape.columnWidthsPt.length;
  // Whether a row's cell on the aligned side reaches the aligned grid edge.
  const reachesEdge = (row: SemanticTableRow): boolean => {
    const cell = side === 'left' ? visualLeft(row) : visualRight(row);
    return side === 'left'
      ? cell?.gridColumn === 0
      : cell !== undefined && cell.gridColumn + cell.gridSpan === columns;
  };
  // A row aligned by its own exception is placed apart (`legacy-row-placement.ts`).
  const aligned = (row: SemanticTableRow) =>
    !placed || rowAlignment(row, shape) === shape.alignment;
  const edgeRow = rows.find((row) => aligned(row) && reachesEdge(row));
  const edgeCell = side === 'left' ? visualLeft : visualRight;
  // A trailing-aligned row places by the leading margin of its first cell.
  const leading =
    edgeRow &&
    (placed && side === 'right'
      ? trailingPlacementInsetPt(edgeRow)
      : edgeCell(edgeRow)?.margins[side]);
  if (leading === undefined || !Number.isFinite(leading) || leading < 0) return undefined;
  // A spaced table places its cells by the first edge row's borders; rows whose edge cells
  // draw another width are unmeasured, so they keep the outer edge.
  const edgeRuleOf = (row: SemanticTableRow): number => {
    const borders = edgeCell(row)?.contentBorders ?? edgeCell(row)?.borders;
    return reservedStrokePt(borders?.[side]);
  };
  const edgeRule = edgeRow && edgeRuleOf(edgeRow);
  // ECMA-376 Part 1 §§17.4.38, 17.4.66 w:tblBorders (CT_TblBorders) and
  // w:tcBorders (CT_TcBorders) supply the side rules. An indented absolute
  // grid can align its text if the margins cover the inner half of each
  // dotted or double band, including its gap (ST_Border, §17.18.2).
  const allowBands = placed && leadingAlignment && indentStated && shape.widthType === 'dxa';
  for (const row of rows) {
    const first = visualLeft(row);
    const last = visualRight(row);
    if (
      !first ||
      !last ||
      // Rows placed alone keep the shared origin or move by their own margins.
      (!placed && reachesEdge(row) && edgeCell(row)?.margins[side] !== leading) ||
      (spaced && reachesEdge(row) && edgeRuleOf(row) !== edgeRule) ||
      (shape.bidiVisual && (first.gridColumn !== 0 || last.gridColumn + last.gridSpan !== columns))
    )
      return undefined;
    for (const cell of row.cells) {
      if (cell.vMergeContinue) continue;
      const borders = cell.contentBorders ?? cell.borders;
      const differentWidths =
        !(placed && cell.rowTableBorders) &&
        reservedStrokePt(borders.left) > 0 &&
        reservedStrokePt(borders.right) > 0 &&
        reservedStrokePt(borders.left) !== reservedStrokePt(borders.right);
      for (const cellSide of ['left', 'right'] as const) {
        const edge = borders[cellSide];
        const margin = cell.margins[cellSide];
        if (!Number.isFinite(margin) || margin < 0) return undefined;
        if (edge.state !== 'edge') continue;
        if ((edge.style === 'single' || edge.style === 'thick') && (!differentWidths || !edge.line))
          continue;
        if (
          !allowBands ||
          (edge.style !== 'dotted' && edge.line !== 'double') ||
          margin < outerBandPt(edge) / 2
        )
          return undefined;
      }
    }
  }
  // The aligned cell's text edge meets the aligned text edge, moved by any indent. The grid
  // stays the same width. Cell margins already start at the centred rule, so they do not add
  // another half-rule; a leading side whose margin is narrower than that half starts its
  // text at the half. A trailing side places by its margin alone.
  const edge = edgeRow && edgeCell(edgeRow);
  if (!edge) return undefined;
  const rule = (edge.contentBorders ?? edge.borders)[side];
  const halfRule = reservedStrokePt(rule) / 2;
  const inset = spaced
    ? spacedContentInsetPt(rows, edge, side, shape, tableBorders!)
    : leadingAlignment && rule.state === 'edge'
      ? Math.max(leading, placed ? legacyOuterHalfPt(rule, halfRule) : halfRule)
      : leading;
  if (inset === undefined) return undefined;
  return side === 'left' && inset !== 0 ? -inset : inset;
}

/** Whether the table or a style it resolves states a table indent (`w:tblInd`, 17.4.50). */
function statesTableIndent(table: OoxmlElement, propertyNodes: readonly OoxmlElement[]): boolean {
  const direct = table.children.find(
    (node) => node.kind !== 'textValue' && node.localName === 'tblPr'
  );
  const nodes = direct && direct.kind !== 'textValue' ? [...propertyNodes, direct] : propertyNodes;
  return nodes.some((props) =>
    props.children.some((node) => node.kind !== 'textValue' && node.localName === 'tblInd')
  );
}

/**
 * How far a legacy table that keeps its outer edge on the text edge moves that edge out for a
 * conditional left cell margin (`w:tblStylePr/w:tcPr/w:tcMar`, 17.7.6.8), in points.
 *
 * A leading-aligned table with an absolute width and no stated indent puts its outer edge on
 * the text edge ({@link legacyFixedTableContentOffset}). Its text stays where the cell margin
 * without conditional formats puts it, so a wider conditional margin of the first row moves
 * the grid out by the difference: a 400-twip first-column margin over a 200-twip margin moves
 * the grid 10pt out, and the text of the first cell stays 10pt inside the text edge. Later
 * rows keep the grid of the first row. Compatibility mode 15 does not move the grid.
 */
export function legacyConditionalLeadingShiftPt(
  table: OoxmlElement,
  propertyNodes: readonly OoxmlElement[],
  rows: readonly SemanticTableRow[],
  shape: SideRuleTableShape
): number {
  const shift = rows[0]?.conditionalLeadingMarginPt;
  if (
    shift === undefined ||
    !hasCompatibilityRule(shape.compatibilityMode, 'fixedTableContentEdgeOrigin') ||
    shape.depth !== 0 ||
    shape.floating ||
    shape.bidiVisual ||
    shape.textBox ||
    separatesBorders(shape) ||
    shape.alignment !== 'left' ||
    shape.widthType !== 'dxa' ||
    rows[0]!.cells[0]?.gridColumn !== 0 ||
    statesTableIndent(table, propertyNodes) ||
    !hasSupportedLegacyTableMargins(table, propertyNodes) ||
    hasUnsupportedRowGeometry(table, { allowGridSkips: true, placedRows: true })
  )
    return 0;
  return shift;
}

/**
 * How far the content edge of a spaced table's outer cell sits in from the table's outer edge
 * on `side`: the frame, the spacing gaps and the cell's own content inset, as layout places
 * them (`table-cell-spacing.ts`).
 */
function spacedContentInsetPt(
  rows: readonly SemanticTableRow[],
  cell: SemanticTableCell,
  side: 'left' | 'right',
  shape: SideRuleTableShape,
  borders: TableBorderBox
): number | undefined {
  const [framed] = withSpacingFrame(
    rows.slice(0, 1),
    borders,
    shape.cellSpacingPt,
    shape.separatedBorders
  );
  const frame = framed?.spacingFrame;
  const geometry = cellSpacingGeometry(shape.columnWidthsPt, shape.cellSpacingPt, frame);
  if (!geometry) return undefined;
  const insets = cellContentInsets(cell, false);
  if (side === 'left') return geometry.cellLeft(cell.gridColumn) + insets.left;
  const total = shape.columnWidthsPt.reduce((sum, width) => sum + width, 0);
  const right =
    geometry.cellLeft(cell.gridColumn) + geometry.cellWidth(cell.gridColumn, cell.gridSpan);
  // The content ends past the text edge by the first column's frame part less the last
  // column's: measured with 0.5 and 6pt outer rules on either side, absolute and percentage
  // widths, to within 0.25pt. Equal outer rules leave the content on the text edge.
  const inset = total - right + insets.right + geometry.leadPt - geometry.trailPt;
  return Number.isFinite(inset) ? inset : undefined;
}
