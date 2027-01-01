import { contentControlsIn } from '../package/content-control-nodes.ts';
import type { OoxmlParagraphNode } from '../package/ooxml-tree.ts';
import { outermostStartingWith } from './tree-op-before-control.ts';
import { directParentOf } from './tree-op-field-end-site.ts';
import { holdsInlineWrappers } from './tree-op-nodes.ts';
import type { InsertionSite, ParagraphOffsetIndex } from './tree-op-segments.ts';

/**
 * The sibling site before a leading control, for an explicit left-biased insertion. A prompt
 * stays whole there, and so does a control that holds one value ({@link holdsInlineWrappers}).
 * {@link outermostStartingWith} gives the links and revisions that the text also leaves.
 */
export function leadingControlSite(
  paragraph: OoxmlParagraphNode,
  offset: number,
  offsets: ParagraphOffsetIndex
): InsertionSite | null {
  const control = contentControlsIn(paragraph).find(
    (entry) => !holdsInlineWrappers(entry.node) && offsets.spanOf(entry.node)?.start === offset
  )?.node;
  if (!control) return null;
  const next = outermostStartingWith(paragraph, control, offset, offsets);
  const holder = directParentOf(paragraph, next.id);
  return holder
    ? {
        kind: 'newRun',
        holder,
        index: holder.children.findIndex((child) => child.id === next.id),
      }
    : null;
}

/** The node a site writes into: the run it joins, or the node a run is minted in. */
export function siteLandingNodeId(site: InsertionSite): string {
  if (site.kind === 'withinValue' || site.kind === 'atBoundary') {
    return site.segment.runId || site.segment.node.id;
  }
  return site.kind === 'newRun' ? site.holder.id : site.run.id;
}
