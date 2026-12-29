// The cells of a floating table and an earlier square-wrapped object outside the table.
//
// A `w:tblpPr` table (`CT_TblPPr`, ECMA-376 Part 1 §17.4.57) and a drawing with `wp:wrapSquare`
// (`CT_WrapSquare`, §20.4.2.17) that is anchored before it (`wp:anchor`, `CT_Anchor`, §20.4.2.3)
// float on their own. The square does not wrap the text in the cells, so the rows keep their
// heights and the table keeps its place, as with an earlier floating table
// (`withoutFloatingTableZones`). The compatibility rule is `floatingTableCellsIgnoreSquares`.
//
// These objects still wrap the cells: one anchored in the table itself, one that a cell of
// another table lays out, one with another wrap mode or a one-sided square, one that an earlier
// section left on a shared sheet, and the objects of the header and footer.
//
// Known limit: when the drawing (`allowOverlap="0"`) or the table (`w:tblOverlap`,
// `CT_TblOverlap`, §17.4.56) refuses overlap, the table stays in place and covers the drawing.

import type { OoxmlElement, OoxmlNode } from '@docx-editor.dev/core/store';
import { floatingTableCellsIgnoreSquares } from './compatibility/compatibility-rules.ts';
import type { ExclusionZone } from './drawing-exclusion.ts';
import { tableTextFrame } from './framed-table-float.ts';
import type { TableFlowDeps } from './table-flow-deps.ts';
import { withoutFloatingTableZones } from './table-float-overlap.ts';

const MAX_ORDER_VISITS = 10_000;

/** The document order of the table's first paragraph, in a bounded preorder walk. */
export function firstParagraphOrder(table: OoxmlElement, deps: TableFlowDeps): number {
  const pending: OoxmlNode[] = [table];
  let visits = 0;
  while (pending.length) {
    const node = pending.pop()!;
    if (++visits > MAX_ORDER_VISITS) break;
    if (node.kind === 'textValue') continue;
    if (node.kind === 'paragraph')
      return deps.paragraphOrderIndex?.(node.id) ?? Number.MAX_SAFE_INTEGER;
    for (let index = node.children.length - 1; index >= 0; index--)
      pending.push(node.children[index]!);
  }
  return Number.MAX_SAFE_INTEGER;
}

/**
 * Whether the cells of floating `table` ignore the squares anchored before it. A table that
 * takes its position from a text frame (`w:framePr`) keeps wrapping, and so does one whose
 * place in the document is not known.
 */
export function ignoresEarlierSquares(table: OoxmlElement, deps: TableFlowDeps): boolean {
  return (
    floatingTableCellsIgnoreSquares(deps.compatibilityMode) &&
    !tableTextFrame(table) &&
    firstParagraphOrder(table, deps) !== Number.MAX_SAFE_INTEGER
  );
}

/** A body drawing outside every table cell whose square wraps text on both sides. */
export function isBodySquare(zone: ExclusionZone, deps: TableFlowDeps): boolean {
  return (
    zone.sourceKind === undefined &&
    !zone.cellSpan &&
    !zone.earlierSection &&
    zone.input.mode === 'square' &&
    zone.input.textSide === 'bothSides' &&
    deps.paragraphOrderIndex?.(zone.anchorParagraphId) !== undefined
  );
}

/** One derived deps object per table and body pass, so memos keyed by deps keep working. */
const cellDeps = new WeakMap<TableFlowDeps, WeakMap<OoxmlElement, TableFlowDeps>>();

/**
 * Table deps for the cells of floating `table`: without the zones of other floating tables, and
 * without the squares anchored before the table where its cells ignore them. The filtered list
 * keeps its identity while the page's zones do.
 */
export function floatingTableCellDeps(table: OoxmlElement, deps: TableFlowDeps): TableFlowDeps {
  const base = withoutFloatingTableZones(deps);
  const zonesOf = base.pageExclusionZones;
  // Only a drawing layout publishes squares.
  if (!zonesOf || !deps.inlineDrawingLayout) return base;
  let tables = cellDeps.get(deps);
  if (!tables) cellDeps.set(deps, (tables = new WeakMap()));
  const known = tables.get(table);
  if (known) return known;
  if (!ignoresEarlierSquares(table, deps)) {
    tables.set(table, base);
    return base;
  }
  const tableOrder = firstParagraphOrder(table, deps);
  const skip = (zone: ExclusionZone): boolean =>
    isBodySquare(zone, deps) && deps.paragraphOrderIndex!(zone.anchorParagraphId)! < tableOrder;
  let source: readonly ExclusionZone[] | undefined;
  let filtered: readonly ExclusionZone[] = [];
  const derived: TableFlowDeps = {
    ...base,
    pageExclusionZones: () => {
      const zones = zonesOf();
      if (zones !== source) {
        source = zones;
        filtered = zones.some(skip) ? zones.filter((zone) => !skip(zone)) : zones;
      }
      return filtered;
    },
  };
  tables.set(table, derived);
  return derived;
}
