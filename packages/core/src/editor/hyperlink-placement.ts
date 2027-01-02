// Where a new link goes when the selection touches an inline content control.
//
// A `w:hyperlink` (ECMA-376 Part 1, 17.16.22) cannot take part of a plain text control
// (17.5.2.44), and it cannot cross the edge of any control. The store refuses both. This module
// answers first, so `can`, the toolbar, and `exec` agree, and a refused link leaves no
// relationship in the package.

import type { OoxmlParagraphNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import type { EditorCommand, ExecResult } from '../contracts/editor.ts';
import { cachedUniqueNode } from '../store/package/ooxml-edit.ts';
import { isRubyElement } from '../store/package/ruby-text.ts';
import { paragraphContentFlags, RUBY } from '../store/package/paragraph-content-flags.ts';
import { contentControlsIn } from '../store/package/content-control-nodes.ts';
import type { TextInsertionBias } from '../store/store/text-edit-op-types.ts';
import { inlineWrapperHost } from '../store/store/tree-op-inline-control-spans.ts';
import {
  effectiveContentLockAt,
  holdsInlineWrappers,
  showsPlaceholderIn,
  isTemporaryControl,
} from '../store/store/tree-op-nodes.ts';
import { isStruckControl } from '../store/store/struck-control-owner.ts';
import { holdsContentControl } from '../store/store/tree-op-restricted-edge.ts';
import {
  containsNode,
  paragraphLength,
  paragraphOffsetIndex,
  segmentsOf,
} from '../store/store/tree-op-segments.ts';
import { placeholderControlForInsertion } from '../store/store/tree-op-content-controls.ts';
import { contentControlAtCaret } from '../store/store/tree-op-validate.ts';
import { offsetPastDeletion } from '../layout/paragraph-lines.ts';
import { STORE_REJECTION_REASONS } from './command-protection.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { partOfNodeId } from './surface-scope.ts';

/** Why a link cannot keep its selected inline content intact. */
export const LINK_DIVIDES_CONTENT_REASON = STORE_REJECTION_REASONS['indivisible-content']!;

/** The caret where a new link's display text goes. */
export interface LinkCaret {
  readonly offset: number;
  readonly bias?: TextInsertionBias;
  /** The prompt the text replaces. Adjacent prompts share an offset, so the offset cannot say. */
  readonly inside?: string;
}

function paragraphIn(part: OoxmlPart, paragraphId: string): OoxmlParagraphNode | null {
  const node = cachedUniqueNode(part.root, paragraphId);
  return node?.kind === 'paragraph' ? (node as OoxmlParagraphNode) : null;
}

/**
 * Where the display text of a link at a collapsed caret goes, or null when no place at the caret
 * can hold a link.
 *
 * Text typed at a control's leading edge enters the control. A plain text control cannot hold a
 * link, so there the text joins the run before the control, or goes in a new run before the
 * control when no such run can hold a link. Text at a prompt replaces the whole prompt, so the
 * link starts where the prompt starts. A tracked insertion (`tracked`) keeps the prompt, so there
 * the link goes beside it. Text in a `w:temporary` control (17.5.2.42) unwraps the control first.
 */
export function linkCaretAt(
  part: OoxmlPart,
  paragraphId: string,
  offset: number,
  tracked: boolean
): LinkCaret | null {
  const paragraph = paragraphIn(part, paragraphId);
  if (!paragraph) return { offset };
  if (!holdsContentControl(paragraph)) {
    // A prompt around whole paragraphs is replaced whole too.
    if (tracked) return { offset };
    return { offset: placeholderControlForInsertion(part, paragraphId, offset)?.offset ?? offset };
  }
  const controls = contentControlsIn(paragraph).map((entry) => entry.node);
  const inline = new Set(controls.map((control) => control.id));
  const offsets = paragraphOffsetIndex(paragraph);
  for (const bias of [undefined, 'preceding', 'left'] as const) {
    const landing = { offset, ...(bias ? { bias } : {}) };
    let control = contentControlAtCaret(part, paragraph, offset, offset, bias);
    // A deleted control is not divided: the store puts the text after the deletion.
    const deleted = control !== null && isStruckControl(part, control.id);
    if (control && deleted) {
      const span = offsets.spanOf(control);
      if (span && offset > span.start && offset < span.end) {
        return linkCaretAt(part, paragraphId, span.end, tracked);
      }
      // A live control that starts here decides, as it does after live text.
      control =
        controls.find(
          (entry) => offsets.spanOf(entry)?.start === offset && !isStruckControl(part, entry.id)
        ) ?? null;
      if (!control) return landing;
    }
    // The outermost prompt around the caret is the one the text replaces. Without one, the store
    // still replaces a prompt that only touches the caret.
    const prompt =
      controls.find(
        (entry) =>
          control && showsPlaceholderIn(entry, paragraphId, part) && containsNode(entry, control.id)
      ) ??
      (tracked ? null : placeholderControlForInsertion(part, paragraphId, offset, bias)?.control);
    if (prompt) {
      // A locked prompt cannot be replaced, but a link can still go beside it.
      if (!tracked && effectiveContentLockAt(part, prompt.id).content) continue;
      // A prompt around the whole paragraph has no span in it, and starts where it starts.
      const { start, end } = offsets.spanOf(prompt) ?? { start: 0, end: offset };
      return tracked
        ? { offset: offset === end ? end : start }
        : { offset: start, inside: prompt.id };
    }
    if (!control || !inline.has(control.id) || holdsInlineWrappers(control)) return landing;
    const span = offsets.spanOf(control);
    const atEdge = span?.start === offset || span?.end === offset;
    if (isTemporaryControl(control) && !deleted && (atEdge || !tracked)) {
      // Once unwrapped, its text no longer keeps the insert out of the control that follows.
      return !tracked && span?.end === offset ? { offset, bias: 'preceding' } : landing;
    }
    // Inside the control, no other place at this caret is outside it.
    if (!atEdge) return null;
  }
  return null;
}

/**
 * Whether a link over `[start, end)` keeps the selected inline content whole.
 *
 * Suggesting mode strikes the range and links a copy of its text (`replacesText`). The copy
 * cannot stand for a control, so a range there also refuses a control it covers. The one
 * exception is a rich text control the range covers exactly: the copy goes inside it.
 */
export function linkRangeKeepsContent(
  part: OoxmlPart,
  paragraphId: string,
  start: number,
  end: number,
  replacesText: boolean
): boolean {
  const paragraph = paragraphIn(part, paragraphId);
  if (!paragraph) return true;
  // A tracked w:hyperlink (CT_Hyperlink, §17.16.22) links a new plain
  // copy. It cannot carry w:ruby (CT_Ruby, §17.3.3.25). Refuse before
  // creating the relationship, including when no label was supplied.
  if (
    replacesText &&
    paragraphContentFlags(paragraph) & RUBY &&
    segmentsOf(paragraph).some((s) => s.start < end && s.end > start && isRubyElement(s.node))
  )
    return false;
  if (!holdsContentControl(paragraph)) return true;
  if (!inlineWrapperHost(paragraph, start, end)) return false;
  if (!replacesText) return true;
  const offsets = paragraphOffsetIndex(paragraph);
  return contentControlsIn(paragraph).every(({ node }) => {
    const span = offsets.spanOf(node);
    if (!span || span.start < start || span.end > end || span.start === span.end) return true;
    return span.start === start && span.end === end && holdsInlineWrappers(node);
  });
}

/** The prompt that text placed at a range's start replaces whole. */
export interface ReplacedPrompt {
  readonly start: number;
  readonly end: number;
  /** The link inside the prompt that goes with it, when `linkId` names one. */
  readonly holdsLink: boolean;
}

/**
 * The prompt (`w:showingPlcHdr`, ECMA-376 Part 1, 17.5.2.39) that new text at `offset` replaces,
 * or null. The insert removes the prompt's text, so a caller that also deletes the old text must
 * not delete that part again.
 */
export function promptReplacedAt(
  part: OoxmlPart,
  paragraphId: string,
  offset: number,
  linkId?: string
): ReplacedPrompt | null {
  const paragraph = paragraphIn(part, paragraphId);
  const prompt = paragraph && placeholderControlForInsertion(part, paragraphId, offset, 'right');
  if (!prompt) return null;
  // A prompt around whole paragraphs has no span in this one: it takes all of the paragraph.
  const span = paragraphOffsetIndex(paragraph).spanOf(prompt.control);
  return {
    start: prompt.offset,
    end: span?.end ?? paragraphLength(paragraph),
    holdsLink: linkId !== undefined && containsNode(prompt.control, linkId),
  };
}

/** Check the same placement rules before enabling a link command. */
export function hyperlinkPlacementRefusal(
  command: EditorCommand,
  surface: PaginatedSurface
): Exclude<ExecResult, { ok: true }> | null {
  if (command.type !== 'insertHyperlink') return null;
  const { anchor, head } = surface.state().selection;
  if (anchor.paragraphId !== head.paragraphId) return null;
  const part = partOfNodeId(surface.session, head.paragraphId) ?? surface.session.part();
  const paragraph = paragraphIn(part, head.paragraphId);
  if (!paragraph) return null;
  const tracked = surface.editingMode() === 'suggest';
  if (!holdsContentControl(paragraph) && !(tracked && paragraphContentFlags(paragraph) & RUBY))
    return null;
  const start = Math.min(anchor.offset, head.offset);
  const end = Math.max(anchor.offset, head.offset);
  // A selection inside an existing link retargets that link, and moves no text.
  const link = surface.hyperlinks.linkAtCaret();
  if (link && start >= link.start && end <= link.end) return null;
  const placed =
    start === end
      ? linkCaretAt(
          part,
          paragraph.id,
          offsetPastDeletion(surface.layout(), paragraph.id, start),
          tracked
        ) !== null
      : linkRangeKeepsContent(part, paragraph.id, start, end, tracked);
  return placed ? null : { ok: false, code: 'unsupported', reason: LINK_DIVIDES_CONTENT_REASON };
}
