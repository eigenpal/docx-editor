// Where an insertion lands at the trailing edge of an inline wrapper: the default site after
// the wrapper, and the `bias: 'preceding'` site at the end of the text run inside it.
//
// Split out of `tree-op-segments.ts`, which is at its line cap; it resolves every other
// insertion site and calls in here.
//
// The default rule puts text typed at the end of a hyperlink (`w:hyperlink`, `CT_Hyperlink`,
// ECMA-376 Part 1 §17.16.22) or a field result (`w:fldChar`, §17.16.18) after the wrapper.
// That is right for a caret the reader placed there. It is wrong for the next letters of a
// word the reader is typing inside the link: the first letter replaced the link's last
// characters and stayed in the link, and the caret then sits at the link's end. The editor
// names this bias for those letters, so they join the run the previous letter went into.

import type { OoxmlElement, OoxmlNode, OoxmlParagraphNode } from '../package/ooxml-tree.ts';
import type { TextInsertionBias } from './text-edit-op-types.ts';
import { inlineContainersOf, isShowingPlaceholder } from './tree-op-nodes.ts';
import { restrictedControlsWithEdgeAt } from './tree-op-restricted-edge.ts';
import {
  insertionDestination,
  paragraphOffsetIndex,
  type InsertionSite,
} from './tree-op-segments.ts';

export type { TextInsertionBias };

export interface TrailingInsertionDestination {
  readonly holderId: string;
  readonly path: ReadonlySet<string>;
  /** The site joins the run that ends at the offset (`bias: 'preceding'`). */
  readonly continues?: true;
}

/**
 * Holder and ancestor ids for the shared unowned trailing insertion site.
 *
 * With `bias: 'preceding'` and a run to join, the site is that run, and `continues` is set:
 * the tracked lane then enters every wrapper on the path to it, and an insertion into your
 * own pending `w:ins` (§17.13.5.18) there extends it.
 */
export function trailingInsertionDestination(
  paragraph: OoxmlParagraphNode,
  offset: number,
  bias?: TextInsertionBias
): TrailingInsertionDestination | null {
  const destination = insertionDestination(paragraph, offset, null, bias);
  const { site } = destination;
  if (
    site.kind === 'atRunIndex' &&
    site.run.id === continuedSite(paragraph, offset, null, bias)?.run.id
  )
    return { holderId: site.run.id, path: destination.path, continues: true };
  if (site.kind !== 'newRun') return null;
  return { holderId: site.holder.id, path: destination.path };
}

/** Whether a value is one of the {@link TextInsertionBias} names. */
export function isTextInsertionBias(value: unknown): value is TextInsertionBias {
  return value === 'left' || value === 'right' || value === 'preceding';
}

/** `bias` as the appliers read it: `'preceding'` only when a run can take the text. */
export function effectiveTextBias(
  paragraph: OoxmlParagraphNode,
  offset: number,
  bias: TextInsertionBias | undefined
): TextInsertionBias | undefined {
  if (bias !== 'preceding') return bias;
  return precedingRunSite(paragraph, offset) ? bias : undefined;
}

/** The `'preceding'` site for an unowned insertion; null for any other bias or no such run. */
export function continuedSite(
  paragraph: OoxmlParagraphNode,
  offset: number,
  owner: OoxmlNode | null,
  bias: TextInsertionBias | undefined
): Extract<InsertionSite, { kind: 'atRunIndex' }> | null {
  return owner === null && bias === 'preceding' ? precedingRunSite(paragraph, offset) : null;
}

/**
 * The site that joins the text run ending at `offset`, or null when no run can take it.
 *
 * Null, so the default rule decides, when nothing ends at the offset, when the text before
 * it is an atom or struck text (`w:del`, §17.13.5.14; `w:moveFrom`, §17.13.5.22), when it
 * is placeholder text (`w:showingPlcHdr`, §17.5.2.39), when it is in a control that typing
 * cannot enter (`w:lock`, §17.5.2.23), or when more run content follows
 * the text in the same run (for example a field's closing `w:fldChar`). Zero-width markers
 * such as a bookmark end between the run and the offset do not count.
 */
export function precedingRunSite(
  paragraph: OoxmlParagraphNode,
  offset: number
): Extract<InsertionSite, { kind: 'atRunIndex' }> | null {
  const offsets = paragraphOffsetIndex(paragraph);
  const segments = offsets.segments;
  let preceding = null;
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index]!;
    if (segment.end < offset) break;
    if (segment.end === offset && segment.start < segment.end) {
      preceding = segment;
      break;
    }
  }
  if (
    !preceding ||
    preceding.node.kind !== 'textValue' ||
    preceding.removeNodeIds !== undefined ||
    !preceding.runId
  )
    return null;
  const ancestors = inlineContainersOf(paragraph, preceding.runId);
  if (
    ancestors.some(
      (node) =>
        node.kind === 'revisionDelete' ||
        node.kind === 'revisionMoveFrom' ||
        (node.kind === 'contentControl' && isShowingPlaceholder(node))
    )
  )
    return null;
  // A control that typing cannot enter keeps the default rule, which types beside it.
  const restricted = restrictedControlsWithEdgeAt(paragraph, offset, offsets);
  if (ancestors.some((node) => restricted.includes(node as OoxmlElement))) return null;
  const run = runIn(paragraph, preceding.runId);
  if (!run) return null;
  const textIndex = run.children.findIndex((child) => holds(child, preceding.node.id));
  const text = run.children[textIndex];
  if (!text || text.kind !== 'text' || textIndex !== run.children.length - 1) return null;
  return { kind: 'atRunIndex', run, index: textIndex + 1 };
}

function holds(node: OoxmlNode, id: string): boolean {
  if (node.id === id) return true;
  return node.kind !== 'textValue' && node.children.some((child) => holds(child, id));
}

function runIn(node: OoxmlNode, id: string): OoxmlElement | null {
  if (node.kind === 'textValue') return null;
  if (node.id === id) return node.kind === 'run' ? node : null;
  for (const child of node.children) {
    const found = runIn(child, id);
    if (found) return found;
  }
  return null;
}
