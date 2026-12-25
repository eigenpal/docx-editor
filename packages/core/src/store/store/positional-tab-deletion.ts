/**
 * Which positional tabs (`w:ptab`, `CT_PTab`, ECMA-376 Part 1 §17.3.3.23) a deletion takes.
 *
 * A positional tab takes no offset in the paragraph's text, so a deletion that removes
 * segments alone leaves it. Its leader (`ST_PTabLeader`, §17.18.72) then still paints: a row
 * of dots stayed behind after everything was selected and deleted.
 *
 * A tab strictly inside the deleted offsets always goes. At an edge the offsets cannot tell
 * which side the tab is on, so the planner names it (`DeleteTextOp.positionalTabIds`) when the
 * deletion goes on past that edge, across a paragraph mark or over a content control.
 */
import {
  findNode,
  removeNode,
  type EditOptions,
  type OoxmlEditResult,
} from '../package/ooxml-edit.ts';
import {
  WML_NAMESPACE_URI,
  type OoxmlNode,
  type OoxmlParagraphNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { paragraphContentFlags, POSITIONAL_TAB } from '../package/paragraph-content-flags.ts';
import { attributeValueOf, effectiveContentLockAt } from './tree-op-nodes.ts';
import { paragraphOffsetIndex } from './tree-op-segments.ts';
import type { TreeDocOp } from './tree-op-types.ts';

interface PlacedTab {
  readonly id: string;
  readonly at: number;
  /** The tab paints a leader, such as a row of dots, and is not already deleted. */
  readonly shown: boolean;
}

const NO_TABS: readonly PlacedTab[] = Object.freeze([]);

/** The paragraph's own positional tabs with their offsets, in document order. */
function positionalTabsOf(paragraph: OoxmlParagraphNode): readonly PlacedTab[] {
  if (!(paragraphContentFlags(paragraph) & POSITIONAL_TAB)) return NO_TABS;
  const offsets = paragraphOffsetIndex(paragraph);
  const tabs: PlacedTab[] = [];
  const pending: { readonly node: OoxmlNode; readonly struck: boolean }[] = [];
  const push = (children: readonly OoxmlNode[], struck: boolean): void => {
    for (let i = children.length - 1; i >= 0; i -= 1) pending.push({ node: children[i]!, struck });
  };
  push(paragraph.children, false);
  while (pending.length) {
    const { node, struck } = pending.pop()!;
    // The offset walk records every node it reaches. A nested story, such as a text box, has
    // offsets of its own, so its tabs have no place here.
    if (node.kind === 'textValue' || node.kind === 'paragraph') continue;
    if (node.localName === 'ptab' && node.namespaceUri === WML_NAMESPACE_URI) {
      const span = offsets.spanOf(node);
      const shown = !struck && (attributeValueOf(node, 'leader') ?? 'none') !== 'none';
      if (span) tabs.push({ id: node.id, at: span.start, shown });
      continue;
    }
    push(node.children, struck || node.kind === 'revisionDelete');
  }
  return tabs;
}

/** The tabs that a `deleteText` of `[start, end)` removes: those inside it and those it names. */
export function positionalTabsDeleted(
  part: OoxmlPart,
  paragraph: OoxmlParagraphNode,
  start: number,
  end: number,
  named: readonly string[] = []
): ReadonlySet<string> {
  const ids = new Set(named);
  for (const tab of positionalTabsOf(paragraph)) {
    if (tab.at > start && tab.at < end && !effectiveContentLockAt(part, tab.id).content) {
      ids.add(tab.id);
    }
  }
  return ids;
}

/**
 * Remove from `part` the tabs that a `deleteText` of `[start, end)` in `paragraph` takes. The
 * part can already have lost the deleted text: a tab that went with it is skipped.
 */
export function removePositionalTabs(
  part: OoxmlPart,
  paragraph: OoxmlParagraphNode,
  start: number,
  end: number,
  named?: readonly string[],
  options?: EditOptions
): OoxmlEditResult {
  let current = part;
  for (const id of positionalTabsDeleted(part, paragraph, start, end, named)) {
    if (!findNode(current, id)) continue;
    const removed = removeNode(current, id, options);
    if (!removed.ok) return removed;
    current = removed.part;
  }
  return { ok: true, part: current };
}

/**
 * Why a `deleteText` cannot run for its range or the positional tabs it names, or null. A range
 * with no characters needs a named tab, and each name must be a tab of the paragraph.
 */
export function positionalTabRefusal(
  part: OoxmlPart,
  paragraph: OoxmlParagraphNode,
  op: Extract<TreeDocOp, { op: 'deleteText' }>
): 'invalid-range' | 'locked' | null {
  const ids = op.positionalTabIds ?? [];
  if (op.start > op.end || (op.start === op.end && ids.length === 0)) return 'invalid-range';
  if (ids.length === 0) return null;
  const own = new Set(positionalTabsOf(paragraph).map((tab) => tab.id));
  if (!ids.every((id) => own.has(id))) return 'invalid-range';
  return ids.some((id) => effectiveContentLockAt(part, id).content) ? 'locked' : null;
}

/**
 * Whether a deletion takes the tabs at one edge of a piece. `'shown'` takes only those that paint
 * a leader. A range over exactly one paragraph's text can be Select All or a pressed word: dots
 * must not stay behind, and a tab that only centers a header must not go with its title.
 */
export type EdgeTabs = boolean | 'shown';

/** One paragraph's piece of a deletion, and whether it takes the content at each edge. */
export interface CoveredPiece {
  readonly paragraphId: string;
  readonly start: number;
  readonly end: number;
  /** The deletion takes what is at `start` without an offset. */
  readonly takesStart: EdgeTabs;
  /** The deletion takes what is at `end` without an offset. */
  readonly takesEnd: EdgeTabs;
}

/**
 * `ops`, the ops that delete the text of `piece`, with the positional tabs the text deletions
 * would leave. One plain text deletion names them itself. Otherwise a deletion of its own goes
 * first, before an op removes a control and moves the offsets.
 */
export function withPositionalTabs<Op extends TreeDocOp>(
  part: OoxmlPart,
  piece: CoveredPiece,
  ops: readonly Op[]
): readonly (Op | Extract<TreeDocOp, { op: 'deleteText' }>)[] {
  const paragraph = findNode(part, piece.paragraphId);
  if (paragraph?.kind !== 'paragraph') return ops;
  const tabs = positionalTabsOf(paragraph);
  if (tabs.length === 0) return ops;
  const { paragraphId, start, end, takesStart, takesEnd } = piece;
  const takes = (edge: EdgeTabs, shown: boolean): boolean => (edge === 'shown' ? shown : edge);
  const ids = tabs
    .filter(
      ({ id, at, shown }) =>
        (at > start || (at === start && takes(takesStart, shown))) &&
        (at < end || (at === end && takes(takesEnd, shown))) &&
        !ops.some((op) => op.op === 'deleteText' && op.start < at && at < op.end) &&
        !effectiveContentLockAt(part, id).content
    )
    .map((tab) => tab.id);
  if (ids.length === 0) return ops;
  const only = ops.length === 1 ? ops[0]! : undefined;
  if (only?.op === 'deleteText') return [{ ...only, positionalTabIds: ids }];
  return [{ op: 'deleteText', paragraphId, start, end: start, positionalTabIds: ids }, ...ops];
}
