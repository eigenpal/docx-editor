import { contentControlsIn } from '../package/content-control-nodes.ts';
import { isInlineRunContainer } from '../package/ooxml-shared.ts';
import type { OoxmlNode, OoxmlParagraphNode } from '../package/ooxml-tree.ts';
import { directParentOf } from './tree-op-field-end-site.ts';
import { holdsInlineWrappers, isShowingPlaceholder } from './tree-op-nodes.ts';
import type { InsertionSite, ParagraphOffsetIndex } from './tree-op-segments.ts';

/**
 * The sibling site before a leading control, for an explicit left-biased insertion. A prompt
 * stays whole there, and so does a control that holds one value ({@link holdsInlineWrappers}).
 *
 * Text before a control with one value also leaves a link or a revision that starts with that
 * control: it is not part of the link, or of another author's insertion (`w:ins`, ECMA-376
 * Part 1, 17.13.5.18). Text before a prompt stays in them, because it can replace text that was
 * in the link.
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
  let next: OoxmlNode = control;
  let ancestor = isShowingPlaceholder(control) ? null : directParentOf(paragraph, control.id);
  while (ancestor && ancestor.id !== paragraph.id) {
    if (isInlineRunContainer(ancestor) && offsets.spanOf(ancestor)?.start === offset) {
      next = ancestor;
    }
    ancestor = directParentOf(paragraph, ancestor.id);
  }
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
