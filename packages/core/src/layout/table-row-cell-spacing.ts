import { WML_NAMESPACE_URI, type OoxmlElement } from '@docx-editor.dev/core/store';
import { tableContentChildren } from '../store/package/content-control-nodes.ts';
import { wmlRevisionChild } from './revision-cell-shading.ts';
import type { TableCellSpacing } from './table-cell-spacing.ts';
import { MAX_CELL_MARGIN_PT } from './table-cell-margins.ts';
import { preferredLengthPt } from './table-widths.ts';

function childNamed(node: OoxmlElement, localName: string): OoxmlElement | undefined {
  for (const child of node.children) {
    if (child.kind !== 'textValue' && child.localName === localName) return child;
  }
  return undefined;
}

const DIGIT_ZERO = /^0+$/;

/** An authored `w:w="0" w:type="dxa"` (CT_TblWidth, ECMA-376 Part 1 §17.4.87), and no other. */
function isExplicitZero(node: OoxmlElement | undefined): boolean {
  if (node?.namespaceUri !== WML_NAMESPACE_URI) return false;
  const stated = (localName: string) =>
    node.attributes.find(
      (attr) => attr.namespaceUri === WML_NAMESPACE_URI && attr.localName === localName
    )?.value;
  return stated('type') === 'dxa' && DIGIT_ZERO.test(stated('w') ?? '');
}

/**
 * What `w:trPr/w:tblCellSpacing` (CT_TblWidth, ECMA-376 Part 1 §17.4.43) says for a whole
 * table: the positive spacing every row states, or that every row keeps an explicit zero.
 * With `tableZero` the table states that zero, so a row that states nothing keeps it too. Rows
 * that differ are an exception this layout does not model: they say nothing for the table, and
 * the walk stops at the first one.
 */
function rowCellSpacing(
  table: OoxmlElement,
  tableZero: boolean
): { readonly zero: boolean; readonly uniformPt?: number } {
  let zero = true;
  let uniformPt: number | undefined;
  let rows = 0;
  for (const rowNode of tableContentChildren(table.children)) {
    if (rowNode.kind !== 'tableRow') continue;
    const properties = wmlRevisionChild(rowNode, 'trPr');
    const node = properties && childNamed(properties, 'tblCellSpacing');
    const value = preferredLengthPt(node, MAX_CELL_MARGIN_PT);
    zero &&= isExplicitZero(node) || (tableZero && !node);
    const uniform =
      value !== undefined &&
      (rows === 0 || (uniformPt !== undefined && Math.abs(value - uniformPt) <= 0.001));
    if (!zero && !uniform) return { zero: false };
    uniformPt = value;
    rows += 1;
  }
  return { zero: zero && rows > 0, ...(uniformPt === undefined ? {} : { uniformPt }) };
}

/**
 * The cell spacing of a table: its own `w:tblCellSpacing` (CT_TblWidth, ECMA-376 Part 1
 * §17.4.45), else its style's, else the one all its rows state (§17.4.43).
 *
 * Both §17.4.66 (`w:tcBorders`, CT_TcBorders) and §17.4.38 (`w:tblBorders`,
 * CT_TblBorders) resolve border conflicts whenever the spacing is zero, however the zero is
 * stated. Layout does that for an omitted spacing and for `w:type="nil"`, but not for an
 * authored `w:w="0" w:type="dxa"` on the table, on every row, or on both: there it keeps each
 * cell's borders apart, as with a positive spacing, and leaves no gap. This holds in
 * compatibility modes 11, 12, 14 and 15, for fixed and AutoFit layouts. The result states that
 * as `separatedBorders`, so a zero gap never has to stand for both.
 *
 * Only those direct forms count. A zero in a table style, `nil`, `auto`, `pct`, an absent
 * type, an invalid value, and rows that disagree with the zero all keep the collapsed borders.
 */
export function resolveTableCellSpacing(
  table: OoxmlElement,
  tableProperties: OoxmlElement | undefined,
  styleSpacingPt: number | undefined
): TableCellSpacing {
  const direct = tableProperties && childNamed(tableProperties, 'tblCellSpacing');
  const directPt = preferredLengthPt(direct, MAX_CELL_MARGIN_PT);
  if (directPt !== undefined) return { cellSpacingPt: directPt };
  const tableZero = isExplicitZero(direct);
  if (!tableZero && styleSpacingPt !== undefined) return { cellSpacingPt: styleSpacingPt };
  const rows = rowCellSpacing(table, tableZero);
  if (rows.zero) return { cellSpacingPt: 0, separatedBorders: true };
  return { cellSpacingPt: styleSpacingPt ?? rows.uniformPt ?? 0 };
}
