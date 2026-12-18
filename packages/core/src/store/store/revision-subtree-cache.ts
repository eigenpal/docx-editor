import type { OoxmlNode, OoxmlTableNode, OoxmlTableRowNode } from '../package/ooxml-tree.ts';
import type { RevisionSite } from './tree-op-revisions.ts';

/** Revision sites of one paragraph or table subtree, memoized on the immutable node. */
export const subtreeSitesCache = new WeakMap<OoxmlNode, readonly RevisionSite[]>();
/** Entries only for nodes `keepsSubtreeMemo` admits. */
export const containsRangeCache = new WeakMap<OoxmlNode, boolean>();

// Removing whole runs in w:tc (CT_Tc, §17.4.65) from a w:tr
// (CT_Row, §17.4.78) or w:tbl (CT_Tbl, §17.4.37) cannot add
// w:ins / w:del (CT_RunTrackChange, §§17.13.5.18, 17.13.5.14) or a
// w:moveFromRangeStart / w:moveToRangeStart (CT_MoveBookmark,
// §§17.13.5.24, 17.13.5.28). Never transfer sites or assume a cache miss
// means no revisions. Their addresses belong to the previous table.
export function retainNegativeRevisionChecks(
  before: OoxmlTableNode | OoxmlTableRowNode,
  cleared: OoxmlTableNode | OoxmlTableRowNode
) {
  const sites = subtreeSitesCache.get(before);
  if (sites?.length === 0) subtreeSitesCache.set(cleared, sites);
  if (containsRangeCache.get(before) === false) containsRangeCache.set(cleared, false);
}
