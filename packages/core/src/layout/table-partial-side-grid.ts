import type { SemanticTableRow } from './semantic-table.ts';
import { reservedStrokePt, type TableBorderSide } from './table-borders.ts';

type VisibleSide = Extract<TableBorderSide, { state: 'edge' }>;

/**
 * Dotted and dot-dash borders center the stroke on the grid line.
 * w:start and w:end (CT_Border, ECMA-376 Part 1
 * §§17.4.33, 17.4.36, 17.4.12 and 17.4.13) use w:val (ST_Border, §17.18.2).
 * The reader groups dotDash with dashed strokes and retains the pattern in line.
 */
export function dottedSideRule(side: TableBorderSide): boolean {
  return side.state === 'edge' && (side.style === 'dotted' || side.line === 'dotDash');
}

export function simpleSideRule(side: VisibleSide): boolean {
  return side.style === 'single' || side.style === 'thick' || dottedSideRule(side);
}

const cache = new WeakMap<readonly SemanticTableRow[], { columns: number; value: boolean }>();
const mixedCache = new WeakMap<
  readonly SemanticTableRow[],
  { columns: number; value: number | undefined }
>();

/**
 * A complete grid with omitted side rules and one width for every visible simple rule.
 * Its missing frame edges do not define a uniform outer-frame offset, but the remaining
 * rules still share their grid lines with cell margins.
 */
export function hasPartialSimpleSideGrid(
  rows: readonly SemanticTableRow[],
  columns: number
): boolean {
  const known = cache.get(rows);
  if (known?.columns === columns) return known.value;
  const read = () => {
    let width: number | undefined;
    let missing = false;
    for (const row of rows) {
      let next = 0;
      for (const cell of row.cells) {
        if (cell.gridColumn !== next) return false;
        next += cell.gridSpan;
        if (cell.vMergeContinue) continue;
        const borders = cell.contentBorders ?? cell.borders;
        for (const side of [borders.left, borders.right]) {
          // A hairline that reserves no width adds nothing to the shared grid line.
          if (side.state !== 'edge' || side.sizePt === 0) {
            missing = true;
            continue;
          }
          if (
            !simpleSideRule(side) ||
            side.widthPt <= 0 ||
            (width !== undefined && side.widthPt !== width)
          )
            return false;
          width = side.widthPt;
        }
      }
      if (next !== columns) return false;
    }
    return missing && width !== undefined;
  };
  const value = read();
  cache.set(rows, { columns, value });
  return value;
}

/** Carry the answer when a row copy changes only its side-rule layout flags. */
export function carryPartialSimpleSideGrid(
  source: readonly SemanticTableRow[],
  copy: readonly SemanticTableRow[]
): void {
  const known = cache.get(source);
  if (known) cache.set(copy, known);
  const mixed = mixedCache.get(source);
  if (mixed) mixedCache.set(copy, mixed);
}

/**
 * The leading rule width of a complete grid whose every side is a visible simple rule, in
 * points, when those rules do not all share one width; else `undefined`.
 *
 * Every row must open with a leading rule of that same width, so the grid has one outer
 * offset. Rules of other widths inside the grid, or on the trailing edge, are allowed.
 */
export function mixedSimpleSideGridLeadPt(
  rows: readonly SemanticTableRow[],
  columns: number
): number | undefined {
  const known = mixedCache.get(rows);
  if (known?.columns === columns) return known.value;
  const read = (): number | undefined => {
    let lead: number | undefined;
    let first: number | undefined;
    let mixed = false;
    for (const row of rows) {
      let next = 0;
      for (const cell of row.cells) {
        if (cell.gridColumn !== next) return undefined;
        next += cell.gridSpan;
        if (cell.vMergeContinue) continue;
        const borders = cell.contentBorders ?? cell.borders;
        for (const side of [borders.left, borders.right]) {
          if (side.state !== 'edge' || !simpleSideRule(side) || reservedStrokePt(side) <= 0)
            return undefined;
          if (first === undefined) first = side.widthPt;
          else if (side.widthPt !== first) mixed = true;
        }
        if (cell.gridColumn === 0 && borders.left.state === 'edge') {
          if (lead !== undefined && borders.left.widthPt !== lead) return undefined;
          lead = borders.left.widthPt;
        }
      }
      if (next !== columns) return undefined;
    }
    return mixed ? lead : undefined;
  };
  const value = read();
  mixedCache.set(rows, { columns, value });
  return value;
}
