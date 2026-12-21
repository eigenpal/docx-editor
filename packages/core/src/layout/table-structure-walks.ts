// Test counts of the walks a table structure read makes over every row of a w:tbl (CT_Tbl,
// ECMA-376 Part 1 §17.4.37). A long table pays for each such walk before its first page shows.

/** A walk over all rows and cells of one table. */
export type TableStructureWalk =
  /** Row exceptions and grid skips, for a legacy table origin. */
  | 'row-geometry'
  /** Cell margin boxes, for a legacy table origin. */
  | 'margin-boxes'
  /** Revisions that make a vertical merge uncertain. */
  | 'plain-merges';

let counts: Record<TableStructureWalk, number> | null = null;

/** @internal Count one whole-table walk. */
export function noteTableStructureWalk(walk: TableStructureWalk): void {
  if (counts) counts[walk] += 1;
}

/** @internal Count whole-table walks until `dispose`. */
export function tableStructureWalkTestRecorder(): Readonly<Record<TableStructureWalk, number>> & {
  dispose(): void;
} {
  const own: Record<TableStructureWalk, number> = {
    'row-geometry': 0,
    'margin-boxes': 0,
    'plain-merges': 0,
  };
  const parent = counts;
  counts = own;
  return {
    get 'row-geometry'() {
      return own['row-geometry'];
    },
    get 'margin-boxes'() {
      return own['margin-boxes'];
    },
    get 'plain-merges'() {
      return own['plain-merges'];
    },
    dispose() {
      if (counts === own) counts = parent;
    },
  };
}
