// Paragraph breaks inside written text: `\n`, `\r`, and `\r\n` start a new paragraph.
import type { AutomationHandleTable } from './handles.ts';
import type { AutomationOperation } from './operations.ts';
import type { PlannedOperation } from './plan-types.ts';
import type { AutomationValue } from './protocol.ts';
import type { AutomationPackageReads } from './reads.ts';
import { revisionDateNow } from './revision-date.ts';
import { resolveSpanRef } from './spans.ts';
import { applyTreeOp, type TreeDocOp } from '../store/store/tree-ops.ts';
import { findNode } from '../store/package/ooxml-edit.ts';
import type { OoxmlParagraphNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { contentControlsIn, findContentControl } from '../store/package/content-control-nodes.ts';
import { isParagraph, paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';
import { contentControlAtCaret } from '../store/store/tree-op-validate.ts';
import { fieldCodeSplitRefusal } from './field-code-split-refusal.ts';

/** The characters a text write treats as a paragraph break. */
const PARAGRAPH_BREAK_IN_TEXT = /[\r\n]/;
/** One break each: a CRLF pair is one break, not two. */
const PARAGRAPH_BREAK = /\r\n|\r|\n/;
/** Paragraph-like characters that a text write still refuses. */
const UNSUPPORTED_BREAK_IN_TEXT = /[\f\u2028\u2029]/;

/** What the planner lends this lane. */
export interface ParagraphBreakPlanning {
  readonly handles: AutomationHandleTable;
  readonly reads: AutomationPackageReads;
  /**
   * Plans the write of the text without its breaks. The write claims its paragraphs for itself,
   * because a split cannot compose with other text edits in the same paragraph.
   */
  readonly planJoined: (operation: AutomationOperation) => PlannedOperation;
  /**
   * Reserves `count` created paragraphs directly after `paragraphId`, in reading order, in the
   * story the joined write pinned. Null when that story does not hold the paragraph.
   */
  readonly reserve: (
    paragraphId: string,
    count: number
  ) => readonly { readonly id: string | null }[] | null;
  /** The runtime author when the write is tracked. */
  readonly trackingAuthor?: string;
  /**
   * The ops as the owner writes them. Suggesting mode tracks a write that this runtime plans
   * untracked, so its deletion strikes text and its text lands after it.
   */
  readonly trackedOps?: (ops: readonly TreeDocOp[]) => readonly TreeDocOp[];
}

/**
 * Whether a break lands inside an inline content control (`w:sdt`, CT_SdtRun, ECMA-376 Part 1,
 * 17.5.2.31). A split there would leave two controls with one `w:id` (Part 1, 17.5.2.18), so the
 * write refuses. A block-level control around the paragraph holds the new paragraphs and is not
 * split.
 *
 * A tracked write's own ops decide where its text goes, so its breaks are read in the paragraph
 * the ops leave. A tracked replacement of a whole prompt strikes the control and writes after
 * it, so a break there splits nothing. A write whose text lands in a control that stays refuses,
 * also when its break falls at the edge of the control. The ops are the ones the owner writes: a
 * browser surface in suggesting mode tracks a write that this runtime plans untracked.
 *
 * An untracked write keeps the caret rule, and its ops can only add a refusal.
 */
function splitsInlineControl(
  part: OoxmlPart,
  ops: readonly TreeDocOp[],
  head: { readonly paragraphId: string; readonly offset: number },
  breaks: readonly number[],
  /** The length of the text without its breaks, written from `head.offset`. */
  length: number,
  tracked: boolean
): boolean {
  const paragraph = findNode(part, head.paragraphId);
  if (!isParagraph(paragraph)) return false;
  // Only a control in the paragraph, or one that a join brings into it, can be split.
  const joins = ops.some((op) => op.op === 'joinParagraphs');
  if (!joins && contentControlsIn(paragraph).length === 0) return false;
  if (!tracked && caretInsideInlineControl(part, paragraph, head.offset)) return true;
  // Deferred validation, as the store's transaction applies them: the store validates the part
  // once when it commits the real ops.
  let trial = part;
  for (const op of ops) {
    const applied = applyTreeOp(trial, op, { deferValidation: true });
    // The commit refuses the same op; until then the caret rule answers.
    if (!applied.ok) return caretInsideInlineControl(part, paragraph, head.offset);
    trial = applied.part;
  }
  const written = findNode(trial, head.paragraphId);
  if (!isParagraph(written)) return false;
  const offsets = paragraphOffsetIndex(written);
  return contentControlsIn(written).some((entry) => {
    const span = offsets.spanOf(entry.node);
    if (!span) return false;
    const holdsText = head.offset < span.end && span.start < head.offset + length;
    return holdsText || breaks.some((at) => span.start < at && at < span.end);
  });
}

/** Whether a caret at `offset`, before the write, is inside a control within the paragraph. */
function caretInsideInlineControl(
  part: OoxmlPart,
  paragraph: OoxmlParagraphNode,
  offset: number
): boolean {
  const control = contentControlAtCaret(part, paragraph, offset, offset);
  return control !== null && findContentControl(paragraph, control.id) !== null;
}

const refuse = (message: string, detail: string): PlannedOperation => ({
  ok: false,
  error: { code: 'unsupported-content', message, detail },
});

/**
 * A text write that holds paragraph breaks, planned as the plain-text paste does it: the text
 * without its breaks goes in first, and one `splitParagraphMany` then cuts the paragraph at each
 * break. Each new paragraph clones the paragraph properties of the paragraph it came from, so a
 * list item stays in its list.
 *
 * Tracked, the split carries the same revision as the inserted text, and the store stamps a
 * `w:rPr/w:ins` on every paragraph mark it adds. Rejecting the change joins the paragraphs again.
 *
 * Answers a range from the first written character to the end of the last written segment, in
 * the last new paragraph. Returns null for an operation this lane does not own.
 */
export function planParagraphBreaks(
  operation: AutomationOperation,
  planning: ParagraphBreakPlanning
): PlannedOperation | null {
  if (operation.op !== 'insertText' && operation.op !== 'replaceSpan') return null;
  const { text } = operation;
  if (typeof text !== 'string' || !PARAGRAPH_BREAK_IN_TEXT.test(text)) return null;
  if (UNSUPPORTED_BREAK_IN_TEXT.test(text))
    return refuse(
      'text carrying a paragraph mark is not written by this host',
      'paragraph-mark-in-text'
    );
  const segments = text.split(PARAGRAPH_BREAK);
  const planned = planning.planJoined({ ...operation, text: segments.join('') });
  if (!planned.ok || planned.kind !== 'command') return planned;
  if (planned.lifecycle || planned.relate || planned.packageEdits?.length)
    return refuse('that write cannot also split its paragraph', 'paragraph-break');

  // WHERE THE TEXT LANDED, as the write itself answers it. A tracked write lands after struck
  // text, so the planner's own answer is the only place that rule is not restated.
  const answered = planned.answer(planning.reads);
  if (answered.kind !== 'span')
    return refuse('that write does not name where its text lands', 'paragraph-break');
  // The start only: the end names text the write has not added yet.
  const { start } = answered.span;
  const landed = resolveSpanRef({ start, end: start }, planning.handles, planning.reads);
  if (!landed.ok || !landed.value)
    return refuse('that write does not name where its text lands', 'paragraph-break');
  const head = landed.value.start;
  const story = planning.reads.story(head.story);
  if (!story) return refuse('that story is not in this document', 'paragraph-break');

  const offsets: number[] = [];
  let at = head.offset;
  for (const segment of segments.slice(0, -1)) {
    at += segment.length;
    offsets.push(at);
  }
  const effective = planning.trackedOps?.(planned.ops) ?? planned.ops;
  const tracked = effective.some((op) => 'revision' in op && op.revision !== undefined);
  if (splitsInlineControl(story.part, effective, head, offsets, segments.join('').length, tracked))
    return {
      ok: false,
      error: {
        code: 'unsupported-capability',
        message: 'a paragraph break cannot split an inline content control',
        detail: 'indivisible-content',
      },
    };
  const fieldCode = fieldCodeSplitRefusal(story.part, head.paragraphId, offsets);
  if (fieldCode) return fieldCode;
  const created = planning.reserve(head.paragraphId, offsets.length);
  if (!created) return refuse('that paragraph is not in this story', 'paragraph-break');

  const written = planned.ops.find(
    (op): op is Extract<TreeDocOp, { op: 'insertText' }> =>
      op.op === 'insertText' && op.revision !== undefined
  );
  const revision = planning.trackingAuthor
    ? (written?.revision ?? { author: planning.trackingAuthor.trim(), date: revisionDateNow() })
    : undefined;
  const split: TreeDocOp = {
    op: 'splitParagraphMany',
    paragraphId: head.paragraphId,
    offsets,
    ...(revision ? { revision } : {}),
  };
  const tail = segments[segments.length - 1]!;
  return {
    ...planned,
    ops: [...planned.ops, split],
    answer: (): AutomationValue => {
      const last = created[created.length - 1]?.id;
      if (!last) return { kind: 'applied' };
      return {
        kind: 'span',
        span: {
          start: {
            paragraph: planning.handles.paragraph(head.paragraphId, story.story),
            offset: head.offset,
          },
          end: { paragraph: planning.handles.paragraph(last, story.story), offset: tail.length },
        },
      };
    },
  };
}
