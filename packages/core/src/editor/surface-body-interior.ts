// A partial selection can enclose every large w:tbl (CT_Tbl, §17.4.37).
// Keep the ordinary join rules for its boundary w:p (CT_P, §17.3.1.22).
import { paragraphTextFromLayout, type SemanticPosition } from '../layout/semantic-interaction.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import { enclosedBookmarkDeletionsByIndex } from '../store/store/tree-op-bookmarks.ts';
import { removeBodyInterior } from '../store/store/whole-body-removal.ts';
import { planRangeDeletion } from './surface-selection-ops.ts';

export function planInteriorDeletion(
  part: OoxmlPart,
  layout: SemanticLayout,
  from: SemanticPosition,
  to: SemanticPosition,
  index: ReadonlyMap<string, number>,
  replace: boolean
) {
  const middle = removeBodyInterior(
    part,
    from,
    to,
    (id) => paragraphTextFromLayout(layout, id).length
  );
  if (!middle) return null;
  const { remaining: source, order } = middle;
  // Bookmark coverage needs the original order, including removed cells.
  // w:bookmarkStart / w:bookmarkEnd (CT_Bookmark / CT_MarkupRange,
  // ECMA-376 Part 1 §§17.13.6.2 and 17.13.6.1).
  const bookmarks = enclosedBookmarkDeletionsByIndex(part, from, to, index);
  const edges = planRangeDeletion(
    layout,
    source,
    from,
    to,
    order,
    undefined,
    false,
    undefined,
    !replace,
    replace
  );
  return {
    prefix: middle.ops,
    order,
    source,
    ops: [...bookmarks, ...edges.ops],
    collapseTo: edges.collapseTo,
  };
}
