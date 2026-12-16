// A nested table (`w:tbl` in `w:tc`, ECMA-376 Part 1, 17.4.37) in a row of exact height
// (`w:trHeight` `w:hRule="exact"`, CT_Height, ST_HeightRule, 17.4.80 and 17.18.37) lays out every
// row. The outer cell clips what passes its bottom, so a nested row that starts above that
// edge shows its top part, and a nested row that starts at or below it shows nothing.
import type { TableFragmentRecord } from './semantic-records.ts';

/** `fragment` without the rows that start at or below `clipBottom`. */
export function nestedRowsAboveClip(
  fragment: TableFragmentRecord,
  clipBottom: number
): TableFragmentRecord {
  const rows = fragment.rows.filter((row) => row.box.y < clipBottom - 0.001);
  if (rows.length === fragment.rows.length) return fragment;
  const last = rows.at(-1);
  const bottom = last ? last.box.y + last.box.height : fragment.box.y;
  return { ...fragment, rows, box: { ...fragment.box, height: bottom - fragment.box.y } };
}
