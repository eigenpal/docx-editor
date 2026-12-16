// Use the same cell-local strokes as paint. Either neighbor can own a shared
// w:insideH or w:insideV (CT_Border, ECMA-376 Part 1 §§17.4.22 and 17.4.24).
// Check w:bottom and w:top (CT_Border, §§17.4.3, 17.4.4, 17.4.74, 17.4.76)
// from w:tcBorders (CT_TcBorders, §17.4.66) or w:tblBorders (CT_TblBorders, §17.4.38).
// w:sz (ST_EighthPointMeasure, §§17.3.4 and 17.18.23) can make a stroke
// extend beyond the normal pointer target, especially at high zoom.
import type { TableFragmentRecord, TableRowFragmentRecord } from './semantic-records.ts';

// A row owns its bottom edge. A grid index identifies a vertical edge.
type Divider = TableRowFragmentRecord | number;

interface Stroke {
  readonly start: number;
  readonly end: number;
  readonly offset: number;
  readonly thickness: number;
}

interface DividerStrokes {
  readonly segments: Stroke[];
  first: number;
  last: number;
}

// Index immutable layout fragments once. Store only painted edges, in points
// relative to the table. Zoom changes the minimum CSS thickness at hit time.
const cache = new WeakMap<TableFragmentRecord, Map<Divider, DividerStrokes>>();

function strokesByDivider(table: TableFragmentRecord) {
  const cached = cache.get(table);
  if (cached) return cached;
  const result = new Map<Divider, DividerStrokes>();
  for (const [i, row] of table.rows.entries()) {
    for (const cell of row.cells) {
      if (cell.paintInert || !cell.borders?.strokes) continue;
      const left = cell.box.x - table.box.x;
      const top = cell.box.y - table.box.y;
      for (const stroke of cell.borders.strokes) {
        const { side, width, height } = stroke;
        const horizontal = side === 'bottom' || side === 'top';
        // The restart cell paints the last row's bottom edge for a
        // w:vMerge (CT_VMerge, §17.4.84). Ignore the fixed top and left edges.
        const key = horizontal
          ? table.rows[side === 'top' ? i - 1 : i + (cell.rowSpan ?? 1) - 1]
          : cell.gridColumn + (side === 'right' ? cell.gridSpan : 0);
        if (key === undefined || key === 0) continue;
        const x = left + stroke.x;
        const y = top + stroke.y;
        const segment = horizontal
          ? { start: x, end: x + width, offset: y, thickness: height }
          : { start: y, end: y + height, offset: x, thickness: width };
        let strokes = result.get(key);
        if (!strokes) {
          strokes = { segments: [], first: Infinity, last: -Infinity };
          result.set(key, strokes);
        }
        strokes.first = Math.min(strokes.first, segment.offset);
        strokes.last = Math.max(strokes.last, segment.offset + segment.thickness);
        strokes.segments.push(segment);
      }
    }
  }
  cache.set(table, result);
  return result;
}

/** A shared grid line can have a border in one row and none in the next. */
export function hasDividerStroke(
  table: TableFragmentRecord,
  divider: Divider,
  along: number
): boolean {
  const strokes = strokesByDivider(table).get(divider);
  return strokes?.segments.some((stroke) => along >= stroke.start && along <= stroke.end) ?? false;
}

/** Distance from the grid line to the farthest side of the stroke under the pointer. */
export function dividerStrokeReach(
  table: TableFragmentRecord,
  divider: Divider,
  edge: number,
  along: number,
  across: number,
  pixelPt: number
): number {
  const strokes = strokesByDivider(table).get(divider);
  if (!strokes || across < strokes.first || across > strokes.last + pixelPt) return 0;
  for (const stroke of strokes.segments) {
    if (along < stroke.start || along > stroke.end || across < stroke.offset) continue;
    const far = stroke.offset + Math.max(pixelPt, stroke.thickness);
    if (across < far) return Math.max(Math.abs(stroke.offset - edge), Math.abs(far - edge));
  }
  return 0;
}
