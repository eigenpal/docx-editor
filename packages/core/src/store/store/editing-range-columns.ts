// Check overlapping table permissions without rescanning the same paragraphs.
import { containingCell, type ColumnRange } from '../package/bookmark-columns.ts';
import type { OoxmlParagraphNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { MAX_TABLE_COLUMNS } from './table-constraints.ts';
import { visualCellOf } from './tree-op-table-cell-shape.ts';

export interface ColumnGrant {
  readonly from: number;
  readonly to: number;
  readonly columns: ColumnRange;
}

interface Candidate {
  readonly position: number;
  readonly first: number;
  readonly last: number;
  readonly firstRow: number;
  readonly lastRow: number;
}

// A merged w:tc must belong wholly to the grant, including its vertical
// owner. Reuse the grid for w:gridBefore and w:gridSpan (CT_DecimalNumber,
// §§17.4.15, 17.4.17), w:vMerge (CT_VMerge, §17.4.84), w:tbl, w:tblGrid,
// w:tr and w:tc (CT_Tbl, CT_TblGrid, CT_Row, CT_Tc, §§17.4.37, 17.4.48,
// 17.4.78, 17.4.65). Never infer a column from a cell's child index.
function candidateCell(
  part: OoxmlPart,
  id: string,
  range: ColumnRange,
  position: number
): Candidate | undefined {
  const entry = containingCell(part, id, range.table);
  if (!entry) return;
  const cell = visualCellOf(range.table, entry);
  return {
    position,
    first: Math.min(entry.startCol, cell.colFrom),
    last: Math.max(entry.endCol, cell.colTo),
    firstRow: cell.rowFrom,
    lastRow: cell.rowTo,
  };
}

function covered(cell: Candidate, range: ColumnRange) {
  return (
    cell.first >= range.first &&
    cell.last <= range.last &&
    cell.firstRow >= range.firstRow &&
    cell.lastRow <= range.lastRow
  );
}

export function includedCell(part: OoxmlPart, id: string, range: ColumnRange) {
  const cell = candidateCell(part, id, range, 0);
  return !!cell && covered(cell, range);
}

// A grant must cover both inclusive column limits of a w:tc (CT_Tc,
// §17.4.65). Reverse the right column so that both tests are prefix tests.
// A sparse two-dimensional Fenwick tree stores the latest closing position
// of all grants that have already started. The table reader bounds both
// coordinates to 1..MAX_TABLE_COLUMNS, independent of the number of grants.
function columnEnds() {
  const latest = new Map<number, ColumnGrant>();
  const stride = MAX_TABLE_COLUMNS + 1;
  return {
    add(grant: ColumnGrant) {
      const { first, last } = grant.columns;
      if (first < 0 || first > last || last >= MAX_TABLE_COLUMNS) return;
      for (let i = first + 1; i <= MAX_TABLE_COLUMNS; i += i & -i) {
        for (let j = MAX_TABLE_COLUMNS - last; j <= MAX_TABLE_COLUMNS; j += j & -j) {
          const key = i * stride + j;
          if ((latest.get(key)?.to ?? -1) < grant.to) latest.set(key, grant);
        }
      }
    },
    covers(cell: Candidate) {
      for (let i = cell.first + 1; i > 0; i &= i - 1) {
        for (let j = MAX_TABLE_COLUMNS - cell.last; j > 0; j &= j - 1) {
          const end = latest.get(i * stride + j);
          if (end && end.to >= cell.position && end.columns.lastRow >= cell.lastRow) return true;
        }
      }
      return false;
    },
  };
}

// A permission can start or end inside a cell. Check the paragraph's
// position as well as the entire w:vMerge (CT_VMerge, §17.4.84) chain.
// Within one table, ending later in the story also ends in the same or a
// later row. Only the latest end for each prefix can make a difference.
export function columnGrantHasText(
  part: OoxmlPart,
  paragraphs: readonly OoxmlParagraphNode[],
  grants: readonly ColumnGrant[],
  supportsText: (paragraph: OoxmlParagraphNode) => boolean
): boolean {
  // Only an overlap needs the index. Ordinary grants stop at the first match.
  let previousEnd = -1;
  const overlaps = grants.some((grant) => {
    const overlap = grant.from <= previousEnd;
    previousEnd = grant.to;
    return overlap;
  });
  const candidates: Candidate[] = [];
  let at = 0;
  for (const { from, to, columns } of grants) {
    at = Math.max(at, from);
    for (; at <= to; at++) {
      const paragraph = paragraphs[at]!;
      if (!supportsText(paragraph)) continue;
      const cell = candidateCell(part, paragraph.id, columns, at);
      if (!cell) continue;
      if (covered(cell, columns)) return true;
      if (overlaps) candidates.push(cell);
    }
  }
  if (!candidates.length) return false;
  // A continuation can belong to an earlier row. Visit each cell in the
  // order of its visual owner, then in paragraph order within that row.
  candidates.sort((a, b) => a.firstRow - b.firstRow || a.position - b.position);
  const ends = columnEnds();
  let next = 0;
  for (const cell of candidates) {
    while (next < grants.length) {
      const grant = grants[next]!;
      if (grant.columns.firstRow > cell.firstRow || grant.from > cell.position) break;
      ends.add(grant);
      next++;
    }
    if (ends.covers(cell)) return true;
  }
  return false;
}
