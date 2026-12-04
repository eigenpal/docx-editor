// Move destinations whose named range has no source (`w:moveToRangeStart`, `CT_MoveBookmark`,
// 17.13.5.28, with no `w:moveFromRangeStart` of the same `w:name`).

import type { OoxmlNode } from '../package/ooxml-tree.ts';
import { addressOf, revisionGroupKey } from './revision-address.ts';
import {
  namedMoveRanges,
  rangesOverMovedMarks,
  type MovedMarkPlace,
} from './revision-named-move-ranges.ts';
import type { RevisionSite } from './tree-op-revisions.ts';

/** A named destination with no source stays, with its paragraph mark, as other DOCX applications keep it. */
export function orphanMoveDestinationSites(
  root: OoxmlNode,
  sites: readonly RevisionSite[]
): ReadonlySet<string> {
  const addresses = new Set<string>();
  if (!sites.some((site) => site.node.localName === 'moveTo')) return new Set();
  const ids = new Set<string>();
  const sourceless = new Set<string>();
  for (const [name, range] of namedMoveRanges(root)) {
    if (range.wrappers.some((node) => node.kind === 'revisionMoveFrom')) continue;
    sourceless.add(name);
    for (const node of range.wrappers) {
      if (node.kind !== 'revisionMoveTo') continue;
      ids.add(node.id);
      const address = addressOf(node);
      if (address) addresses.add(revisionGroupKey(address, 'moveTo'));
    }
  }
  // A destination paragraph's mark carries its own `w:id`: it belongs to the move when the
  // range is still open where the mark stands, at the paragraph's end.
  const covering =
    sourceless.size > 0 ? rangesOverMovedMarks(root) : new Map<string, MovedMarkPlace>();
  for (const site of sites) {
    if (!site.paragraphMark || site.node.localName !== 'moveTo') continue;
    const address = addressOf(site.node);
    if (!address) continue;
    if (
      addresses.has(revisionGroupKey(address, 'moveTo')) ||
      (covering.get(site.node.id)?.ranges ?? []).some((name) => sourceless.has(name))
    )
      ids.add(site.node.id);
  }
  return ids;
}
