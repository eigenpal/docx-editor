// What a revision decision does to tracked table row moves beyond their own marks.
//
//   - Rejecting a move accepts the other insertions in its moved-away rows (`w:ins`, 17.13.5.16
//     to 17.13.5.18): the rows come back as the move saw them, as other DOCX applications do.
//   - Rejecting the row insertion (`w:trPr/w:ins`, 17.13.5.17) of every moved-away row removes
//     those rows, and the arrived rows read as inserted by the move's author.
//   - A move in the locked form spends its named range markers (`CT_MoveBookmark`, 17.13.5.24
//     and 17.13.5.28; ends `CT_Markup`, 17.13.5.23 and 17.13.5.27), and on reject the custom XML
//     deletion markers of its restored rows.

import { findNode, replaceNode, type EditOptions } from '../package/ooxml-edit.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { namedMoveRanges } from './revision-named-move-ranges.ts';
import {
  lockedMoveMarkers,
  orphanedArrivals,
  sourceRowInsertions,
} from './revision-table-moved-rows.ts';
import type { RevisionSite } from './tree-op-revisions.ts';

export interface RowMoveDecision {
  /** The decided sites, with the insertions a move rejection accepts. */
  readonly matched: readonly RevisionSite[];
  /** The sites decided with the requested action. */
  readonly rejected: readonly RevisionSite[];
  /** The action each decided site takes. */
  readonly actionOf: (site: RevisionSite) => 'accept' | 'reject';
  /** Move markers the decision spends. */
  readonly markers: readonly string[];
  /** The decided part with the arrived rows of orphaned moves recorded as insertions. */
  readonly settle: (
    part: OoxmlPart,
    mint: () => string,
    options: EditOptions | undefined
  ) => OoxmlPart | null;
}

export function rowMoveDecision(
  root: OoxmlNode,
  sites: readonly RevisionSite[],
  selected: ReadonlySet<string>,
  matched: readonly RevisionSite[],
  action: 'accept' | 'reject'
): RowMoveDecision {
  const accepted =
    action === 'reject' ? sourceRowInsertions(root, sites, selected) : new Set<string>();
  const all = accepted.size
    ? sites.filter((site) => selected.has(site.node.id) || accepted.has(site.node.id))
    : matched;
  const orphaned = action === 'reject' ? orphanedArrivals(root, sites, selected) : [];
  const ranges = (name: string) => namedMoveRanges(root).get(name)?.markers ?? [];
  const markers = [
    ...lockedMoveMarkers(root, new Set(all.map((site) => site.node.id)), action, ranges),
    ...orphaned.flatMap(({ name }) => ranges(name).map((marker) => marker.id)),
  ];
  return {
    matched: all,
    rejected: accepted.size ? all.filter((site) => !accepted.has(site.node.id)) : all,
    actionOf: (site) => (accepted.has(site.node.id) ? 'accept' : action),
    markers,
    settle: (part, mint, options) => {
      // Each moved paragraph mark (`w:moveTo`, 17.13.5.26) becomes a paragraph mark insertion,
      // and each move wrapper (17.13.5.25) an insertion, with the same attribution.
      let current = part;
      for (const id of orphaned.flatMap(({ retag }) => retag)) {
        const node = findNode(current, id);
        if (!node || node.kind === 'textValue') continue;
        // A fresh id: collaboration replicates a new node, not a renamed one.
        const inserted = {
          ...node,
          id: mint(),
          kind: node.kind === 'revisionMoveTo' ? 'revisionInsert' : node.kind,
          localName: 'ins',
        } as OoxmlElement;
        const next = replaceNode(current, id, inserted, options);
        if (!next.ok) return null;
        current = next.part;
      }
      return current;
    },
  };
}
