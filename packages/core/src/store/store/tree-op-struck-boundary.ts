import { isContentRevisionKind } from '../package/ooxml-shared.ts';
import type { OoxmlNode, OoxmlParagraphNode } from '../package/ooxml-tree.ts';
import { siblingSite } from './tree-op-before-control.ts';
import { inlineContainersOf } from './tree-op-nodes.ts';
import {
  paragraphOffsetIndex,
  segmentAncestryNodeId,
  type InsertionSite,
} from './tree-op-segments.ts';

/**
 * The site beside a deletion, for text that a named content control owns (`w:sdt`, CT_SdtRun,
 * ECMA-376 Part 1, 17.5.2.31) and that would land in struck text of that control (`w:del`,
 * 17.13.5.14; `w:moveFrom`, 17.13.5.22). Text in a deletion is not new text, and it goes when
 * the deletion is accepted. The site stays in the control, and it leaves each revision that
 * holds the deletion there. Null when the site is not in such a deletion.
 */
export function siteBesideOwnedDeletion(
  paragraph: OoxmlParagraphNode,
  offset: number,
  owner: OoxmlNode,
  site: InsertionSite
): InsertionSite | null {
  if (site.kind !== 'withinValue' && site.kind !== 'atBoundary') return null;
  const ancestors = inlineContainersOf(paragraph, segmentAncestryNodeId(site.segment));
  const ownerAt = ancestors.findIndex((node) => node.id === owner.id);
  // The innermost is first. An owner that is not in the paragraph holds all of it.
  const owned = (ownerAt < 0 ? ancestors : ancestors.slice(0, ownerAt)).filter((node) =>
    isContentRevisionKind(node.kind)
  );
  const wrapper = owned.at(-1);
  if (
    !wrapper ||
    !owned.some((node) => node.kind === 'revisionDelete' || node.kind === 'revisionMoveFrom')
  )
    return null;
  const offsets = paragraphOffsetIndex(paragraph);
  const after = (offsets.spanOf(wrapper)?.start ?? offset) < offset;
  return siblingSite(paragraph, offset, wrapper, after, offsets, site.segment.runId);
}
