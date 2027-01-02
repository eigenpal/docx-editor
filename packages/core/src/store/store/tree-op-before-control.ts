import { contentControlsIn } from '../package/content-control-nodes.ts';
import { findNode } from '../package/ooxml-edit.ts';
import { isInlineRunContainer } from '../package/ooxml-shared.ts';
import type {
  OoxmlElement,
  OoxmlNode,
  OoxmlParagraphNode,
  OoxmlPart,
} from '../package/ooxml-tree.ts';
import { isCommentAnchorRun } from './retained-range-markers.ts';
import { isInertMarker } from './revision-marker-content.ts';
import type {
  AfterControlBias,
  BeforeControlBias,
  TextInsertionBias,
} from './text-edit-op-types.ts';
import { directParentOf } from './tree-op-field-end-site.ts';
import { leadingControlSite } from './tree-op-leading-prompt-site.ts';
import { isShowingInlinePlaceholder } from './tree-op-nodes.ts';
import {
  paragraphOffsetIndex,
  type InsertionSite,
  type ParagraphOffsetIndex,
} from './tree-op-segments.ts';
import type { TreeOpRejection } from './tree-op-types.ts';

/** Whether a bias names the content control that the insertion goes before. */
export function isBeforeControlBias(bias: unknown): bias is BeforeControlBias {
  return (
    typeof bias === 'object' &&
    bias !== null &&
    'before' in bias &&
    typeof bias.before === 'string' &&
    bias.before.length > 0
  );
}

/** Whether a bias names the content control that the insertion goes after. */
export function isAfterControlBias(bias: unknown): bias is AfterControlBias {
  return (
    typeof bias === 'object' &&
    bias !== null &&
    'after' in bias &&
    typeof bias.after === 'string' &&
    bias.after.length > 0
  );
}

/**
 * The node that text before `control` goes directly before: the control, or the outermost link or
 * revision that starts with it. Text before a control with a value is not part of that link, or of
 * another author's insertion (`w:ins`, ECMA-376 Part 1, 17.13.5.18). Text before a prompt stays in
 * them, because it can replace text that was in the link.
 */
export function outermostStartingWith(
  paragraph: OoxmlParagraphNode,
  control: OoxmlNode,
  offset: number,
  offsets: ParagraphOffsetIndex
): OoxmlNode {
  let next = control;
  let ancestor = isShowingInlinePlaceholder(control) ? null : directParentOf(paragraph, control.id);
  while (ancestor && ancestor.id !== paragraph.id) {
    if (isInlineRunContainer(ancestor) && offsets.spanOf(ancestor)?.start === offset)
      next = ancestor;
    ancestor = directParentOf(paragraph, ancestor.id);
  }
  return next;
}

/** The site of a {@link BeforeControlBias}: null for another bias, or when the control moved. */
export function siteBeforeControl(
  paragraph: OoxmlParagraphNode,
  offset: number,
  bias: unknown
): InsertionSite | null {
  if (!isBeforeControlBias(bias)) return null;
  const offsets = paragraphOffsetIndex(paragraph);
  const control = contentControlsIn(paragraph).find(({ node }) => node.id === bias.before)?.node;
  if (!control || offsets.spanOf(control)?.start !== offset) return null;
  const next = outermostStartingWith(paragraph, control, offset, offsets);
  return siblingSite(paragraph, offset, next, false, offsets);
}

/**
 * The site of an {@link AfterControlBias}: null for another bias, or when the control moved. The text
 * also goes after each link or revision that ends with the control, as it does at their own end.
 */
function siteAfterControl(
  paragraph: OoxmlParagraphNode,
  offset: number,
  bias: unknown
): InsertionSite | null {
  if (!isAfterControlBias(bias)) return null;
  const offsets = paragraphOffsetIndex(paragraph);
  const control = contentControlsIn(paragraph).find(({ node }) => node.id === bias.after)?.node;
  if (!control || offsets.spanOf(control)?.end !== offset) return null;
  let last: OoxmlNode = control;
  let ancestor = directParentOf(paragraph, control.id);
  while (ancestor && ancestor.id !== paragraph.id) {
    if (isInlineRunContainer(ancestor) && offsets.spanOf(ancestor)?.end === offset) last = ancestor;
    ancestor = directParentOf(paragraph, ancestor.id);
  }
  return siblingSite(paragraph, offset, last, true, offsets);
}

/** The site of a bias that names a control: {@link BeforeControlBias} or {@link AfterControlBias}. */
export function siteBesideNamedControl(
  paragraph: OoxmlParagraphNode,
  offset: number,
  bias: unknown
): InsertionSite | null {
  return siteBeforeControl(paragraph, offset, bias) ?? siteAfterControl(paragraph, offset, bias);
}

/** The site beside a control with an edge at `offset`, for a bias that asks for that side. */
export function siteAskedBesideControl(
  paragraph: OoxmlParagraphNode,
  offset: number,
  bias: TextInsertionBias | undefined
): InsertionSite | null {
  return bias === 'left'
    ? leadingControlSite(paragraph, offset, paragraphOffsetIndex(paragraph))
    : siteBesideNamedControl(paragraph, offset, bias);
}

/**
 * Why the `bias` of an insertion is refused, or null. Only text takes `'preceding'`. A
 * {@link BeforeControlBias} names a control that starts at the offset, and an
 * {@link AfterControlBias} one that ends there. It is the only place that the op names.
 */
export function insertionBiasRefusal(
  part: OoxmlPart,
  paragraph: OoxmlParagraphNode,
  op: {
    readonly op: string;
    readonly offset: number;
    readonly bias?: TextInsertionBias;
    readonly inside?: string;
    readonly shown?: unknown;
  }
): TreeOpRejection | null {
  const { bias } = op;
  if (op.shown !== undefined && !Array.isArray(op.shown)) return 'invalidArgs';
  if (bias === undefined || bias === 'left' || bias === 'right') return null;
  if (bias === 'preceding') return op.op === 'insertText' ? null : 'invalidArgs';
  const named = isBeforeControlBias(bias)
    ? bias.before
    : isAfterControlBias(bias)
      ? bias.after
      : undefined;
  if (named === undefined || op.inside !== undefined) return 'invalidArgs';
  const control = findNode(part, named);
  if (!control) return 'unknown-content-control';
  if (control.kind !== 'contentControl') return 'not-a-content-control';
  return siteBesideNamedControl(paragraph, op.offset, bias) ? null : 'offset-out-of-range';
}

/**
 * The sibling before `index` that holds content. Markers with no width can come between, such as
 * the end of a comment range with its reference (`w:commentRangeEnd`, ECMA-376 Part 1, 17.13.4.3),
 * and so can a control with no content.
 */
export function contentSiblingBefore(
  holder: OoxmlElement,
  index: number,
  offsets: ParagraphOffsetIndex
): OoxmlNode | undefined {
  for (let at = index - 1; at >= 0; at -= 1) {
    const sibling = holder.children[at]!;
    const span = sibling.kind === 'contentControl' ? offsets.spanOf(sibling) : null;
    const empty = span !== null && span !== undefined && span.start === span.end;
    if (!empty && !isInertMarker(sibling) && !isCommentAnchorRun(sibling)) return sibling;
  }
  return undefined;
}

/** Run content that text can follow in the same run (`w:t`, `w:tab`, `w:br`). */
const PLAIN_RUN_CONTENT: ReadonlySet<string> = new Set(['text', 'tab', 'hardBreak']);

/**
 * The site directly before or after `node`. Before it, text joins the run that ends there, as
 * text does at each other run boundary. Else a new run takes the text, after struck text there.
 */
export function siblingSite(
  paragraph: OoxmlParagraphNode,
  offset: number,
  node: OoxmlNode,
  after: boolean,
  offsets: ParagraphOffsetIndex,
  formattingRunId?: string
): InsertionSite | null {
  const holder = directParentOf(paragraph, node.id);
  const at = holder ? holder.children.findIndex((child) => child.id === node.id) : -1;
  if (!holder || at < 0) return null;
  const prior = after ? undefined : contentSiblingBefore(holder, at, offsets);
  if (
    prior?.kind === 'run' &&
    offsets.spanOf(prior)?.end === offset &&
    PLAIN_RUN_CONTENT.has(prior.children.at(-1)?.kind ?? '')
  )
    return { kind: 'atRunIndex', run: prior, index: prior.children.length };
  // Text follows the struck text it replaces (`w:del`, 17.13.5.14), before the markers after it.
  const struck =
    prior?.kind === 'revisionDelete' && offsets.spanOf(prior)?.end === offset ? prior.id : null;
  return {
    kind: 'newRun',
    holder,
    index: after ? at + 1 : struck ? holder.children.findIndex(({ id }) => id === struck) + 1 : at,
    ...(formattingRunId ? { formattingRunId } : {}),
  };
}
