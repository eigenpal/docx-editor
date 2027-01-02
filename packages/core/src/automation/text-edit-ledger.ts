import type { AutomationHandleTable } from './handles.ts';
import { modelTextOf } from './line-break-text.ts';
import type { PlannedOperation } from './plan-types.ts';
import { spanValue, type ResolvedRange } from './spans.ts';
import { applyTreeOp, paragraphTextOf, type TreeDocOp } from '../store/store/tree-ops.ts';
import type { OoxmlNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { WML_NAMESPACE_URI } from '../store/package/ooxml-tree.ts';
import { findNode } from '../store/package/ooxml-edit.ts';
import { placeholderControlForInsertion } from '../store/store/tree-op-content-controls.ts';
import {
  contentControlPropertiesOf,
  contentControlsIn,
} from '../store/package/content-control-nodes.ts';
import { paragraphOffsetIndex, segmentsOf, type Segment } from '../store/store/tree-op-segments.ts';
import { FIELD, paragraphContentFlags } from '../store/package/paragraph-content-flags.ts';
import { textFormFieldsOf } from '../store/store/text-form-fields.ts';
import { coveredControlDeleteOps } from '../store/store/covered-control-delete.ts';

interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly length: number;
  /** Final offsets change when later source-coordinate edits precede this result. */
  readonly result: { start: number; end: number };
}

/** Only direct text runs have an unconditional delete/insert length delta in every host. */
export function isPlainTextParagraph(node: OoxmlNode | null | undefined): boolean {
  if (node?.kind !== 'paragraph') return false;
  return node.children.every((child) => {
    if (child.namespaceUri !== WML_NAMESPACE_URI) return false;
    if (child.localName === 'pPr') return true;
    return (
      child.kind === 'run' &&
      child.children.every(
        (content) =>
          content.namespaceUri === WML_NAMESPACE_URI &&
          (content.localName === 'rPr' ||
            (content.localName === 't' &&
              content.children.every((value) => value.kind === 'textValue')))
      )
    );
  });
}

export function isPlainTextTarget(part: OoxmlPart, paragraphId: string, offset: number): boolean {
  return (
    isPlainTextParagraph(findNode(part, paragraphId)) &&
    placeholderControlForInsertion(part, paragraphId, offset) === null
  );
}

/** A prompt insertion may clear other text, but its returned range must still name the insertion. */
export function placeholderInsertionRefusal(
  part: OoxmlPart,
  paragraphId: string,
  offset: number,
  text: string
): PlannedOperation | null {
  const prompt = placeholderControlForInsertion(part, paragraphId, offset);
  if (!prompt) return null;
  const candidate =
    offset === prompt.offset
      ? applyTreeOp(part, { op: 'insertText', paragraphId, offset, text })
      : null;
  if (
    candidate?.ok &&
    paragraphTextOf(candidate.part, paragraphId)?.slice(offset, offset + text.length) ===
      modelTextOf(text)
  )
    return null;
  return {
    ok: false,
    error: {
      code: 'unsupported-capability',
      message: 'insert at the placeholder start or replace the complete prompt',
      // The prompt is one unit: insert at its start, or replace all of it.
      detail: 'indivisible-content',
    },
  };
}

function overlaps(a: TextEdit, start: number, end: number): boolean {
  if (a.start === a.end) return start < a.start && a.start < end;
  if (start === end) return a.start < start && start < a.end;
  return Math.max(a.start, start) < Math.min(a.end, end);
}

/** Rebase disjoint edits from the batch snapshot while retaining final result ranges. */
export class TextEditLedger {
  readonly #paragraphs = new Map<string, TextEdit[]>();

  has(paragraphId: string): boolean {
    return this.#paragraphs.has(paragraphId);
  }

  append(
    paragraphId: string,
    start: number,
    end: number,
    length: number,
    prepend = false
  ): {
    readonly start: number;
    readonly end: number;
    readonly result: { readonly start: number; readonly end: number };
  } | null {
    const edits = this.#paragraphs.get(paragraphId) ?? [];
    if (edits.some((edit) => overlaps(edit, start, end))) return null;
    let mappedStart = start;
    let mappedEnd = end;
    for (const edit of edits) {
      const delta = edit.length - (edit.end - edit.start);
      if (edit.end <= start && !(prepend && edit.start === start && edit.end === start))
        mappedStart += delta;
      if (edit.end < end || (edit.end === end && edit.start !== edit.end)) mappedEnd += delta;
    }
    if (start === end) mappedEnd = mappedStart;
    const delta = length - (end - start);
    for (const edit of edits) {
      // Inserts sharing one point retain call order. Other edits at an earlier
      // boundary precede the existing result and move both of its endpoints.
      if (
        end <= edit.start &&
        !(start === end && edit.start === edit.end && start === edit.start && !prepend)
      ) {
        edit.result.start += delta;
        edit.result.end += delta;
      }
    }
    const result = { start: mappedStart, end: mappedStart + length };
    edits.push({ start, end, length, result });
    this.#paragraphs.set(paragraphId, edits);
    return { start: mappedStart, end: mappedEnd, result };
  }
}

export function planPlainTextEdit(
  ledger: TextEditLedger,
  range: ResolvedRange,
  text: string,
  handles: AutomationHandleTable,
  prepend = false
): PlannedOperation {
  const paragraphId = range.start.paragraphId;
  const edit = ledger.append(
    paragraphId,
    range.start.offset,
    range.end.offset,
    text.length,
    prepend
  );
  if (!edit)
    return {
      ok: false,
      error: {
        code: 'conflicting-operations',
        message: 'text edits overlap in the batch snapshot',
        detail: 'paragraph-claimed',
      },
    };
  const ops = replacementTextOps(paragraphId, edit.start, edit.end, text);
  return {
    ok: true,
    kind: 'command',
    ops,
    story: range.start.story,
    answer: () => ({
      kind: 'span',
      span: spanValue(
        {
          start: { ...range.start, offset: edit.result.start },
          end: { ...range.start, offset: edit.result.end },
        },
        handles
      ),
    }),
  };
}

/** A replacement inherits the first targeted run, including at a run boundary. */
function replacementTextOps(
  paragraphId: string,
  start: number,
  end: number,
  text: string
): TreeDocOp[] {
  const ops: TreeDocOp[] = [];
  if (text.length)
    ops.push({
      op: 'insertText',
      paragraphId,
      offset: start,
      text,
      ...(end > start ? { bias: 'right' as const } : {}),
    });
  if (end > start)
    ops.push({ op: 'deleteText', paragraphId, start: start + text.length, end: end + text.length });
  return ops;
}

// FORMTEXT (§17.16.5.22), w:fldChar (CT_FldChar §17.16.18), w:ffData
// (CT_FFData §17.16.17), w:textInput (CT_FFTextInput §17.16.33).
// Identify one result before changing any text. A collapsed endpoint between
// two results has no field identity. A replacement across both has two.
export function planTextFormWrite(
  part: OoxmlPart,
  range: ResolvedRange,
  text: string,
  paragraphBreak: boolean
): { ok: true; ops: TreeDocOp[] } | Extract<PlannedOperation, { ok: false }> | null {
  if (!text && !paragraphBreak) return null;
  const { paragraphId, offset: start } = range.start;
  const end = range.end.offset;
  const paragraph = findNode(part, paragraphId);
  if (paragraph?.kind !== 'paragraph' || !(paragraphContentFlags(paragraph) & FIELD)) return null;
  let textFormFieldId: string | undefined;
  for (const field of textFormFieldsOf(paragraph)) {
    const overlaps = start < field.end && end > field.start;
    const atField = start === end && start >= field.start && start <= field.end;
    if (!overlaps && !atField) continue;

    // The paragraph planner removes breaks before planning text. A lone
    // break must not delete or split a result across w:p (CT_P §17.3.1.22).
    const splits = paragraphBreak && overlaps;
    if (splits || textFormFieldId !== undefined || start < field.start || end > field.end)
      return {
        ok: false,
        error: {
          code: 'unsupported-capability',
          message: splits
            ? 'a text form result cannot contain a paragraph break'
            : 'replace text inside one form field to identify the target',
          detail: 'indivisible-content',
        },
      };
    textFormFieldId = field.fieldNodeId;
  }
  if (textFormFieldId === undefined || start === end) return null;
  // A deletion can leave several empty runs at the same offset. Keep the
  // selected w:r (CT_R §17.3.2.25) and its w:rPr (CT_RPr §17.3.2.28).
  const textFormRunId = segmentsOf(paragraph).find((s) => s.start <= start && start < s.end)?.runId;
  // Delete first so w:maxLength (CT_DecimalNumber §17.16.26) applies to the final value.
  return {
    ok: true,
    ops: [
      { op: 'deleteText', paragraphId, start, end, textFormFieldId },
      { op: 'insertText', paragraphId, offset: start, text, textFormFieldId, textFormRunId },
    ],
  };
}

/** Verify complex single replacements before using the ordinary source-coordinate delta. */
export function planSingleTextReplacement(
  part: OoxmlPart,
  range: ResolvedRange,
  text: string,
  handles: AutomationHandleTable,
  paragraphBreak: boolean
): PlannedOperation {
  const paragraphId = range.start.paragraphId;
  const form = planTextFormWrite(part, range, text, paragraphBreak);
  if (form && !form.ok) return form;
  const original = paragraphTextOf(part, paragraphId);
  // Canonical insertion into a placeholder consumes its entire prompt itself.
  const prompt = placeholderControlForInsertion(part, paragraphId, range.start.offset);
  // A deletion over inline controls removes each one it reaches past both boundaries of, and
  // empties the others it holds all of (`covered-control-delete.ts`).
  const covered =
    text.length === 0
      ? coveredControlDeleteOps(
          part,
          { paragraphId, start: range.start.offset, end: range.end.offset },
          { prompts: 'remove' }
        )
      : null;
  const ops: TreeDocOp[] =
    covered ??
    form?.ops ??
    (prompt && text.length
      ? [{ op: 'insertText', paragraphId, offset: range.start.offset, text, bias: 'right' }]
      : replacementTextOps(paragraphId, range.start.offset, range.end.offset, text));
  let candidate = part;
  for (const op of ops) {
    const result = applyTreeOp(candidate, op);
    if (!result.ok)
      return {
        ok: false,
        error: {
          code: 'unsupported-content',
          message: 'that replacement cannot preserve the targeted text safely',
          detail: result.reason,
        },
      };
    candidate = result.part;
  }
  const after = paragraphTextOf(candidate, paragraphId);
  const expected =
    original === null
      ? null
      : original.slice(0, range.start.offset) +
        modelTextOf(text) +
        original.slice(range.end.offset);
  // A control the deletion emptied shows its prompt: the deletion stands when that prompt text
  // is the only difference from the expected text.
  const promptAccepted =
    expected !== null &&
    after !== null &&
    text.length === 0 &&
    withoutNewPrompts(part, candidate, paragraphId, after) === expected;
  if (expected === null || (after !== expected && !promptAccepted)) {
    // Each refusal names a reason token, so it carries a stable `edit.*` inner code.
    if (prompt)
      return {
        ok: false,
        error: {
          code: 'unsupported-capability',
          message: 'replace the complete placeholder prompt to avoid consuming unrelated text',
          detail: 'indivisible-content',
        },
      };
    // Text inside a tracked deletion (`w:del`, CT_RunTrackChange, ECMA-376 §17.13.5.14) cannot
    // take a plain replacement in place: the new text lands beside the deletion instead.
    if (touchesDeletedText(part, paragraphId, range.start.offset, range.end.offset))
      return {
        ok: false,
        error: {
          code: 'unsupported-revision',
          message: 'that replacement covers text inside a tracked deletion',
          detail: 'unsupported-revision',
        },
      };
    return {
      ok: false,
      error: {
        code: 'unsupported-content',
        message: 'that replacement changes the expected text positions',
        detail: 'unsupported',
      },
    };
  }
  return {
    ok: true,
    kind: 'command',
    ops,
    story: range.start.story,
    answer: () => ({
      kind: 'span',
      span: spanValue(
        { start: range.start, end: { ...range.start, offset: range.start.offset + text.length } },
        handles
      ),
    }),
  };
}

/** Whether deleted text (`w:delText`) lies in the range, or around a collapsed range. */
function touchesDeletedText(
  part: OoxmlPart,
  paragraphId: string,
  start: number,
  end: number
): boolean {
  const paragraph = findNode(part, paragraphId);
  if (paragraph?.kind !== 'paragraph') return false;
  const deleted = (segment: Segment): boolean => {
    const run = findNode(part, segment.runId);
    return (
      run?.kind === 'run' &&
      run.children.some(
        (child) =>
          child.kind === 'deletedText' && child.children.some((value) => value === segment.node)
      )
    );
  };
  return segmentsOf(paragraph).some(
    (segment) =>
      deleted(segment) &&
      (start === end
        ? segment.start < start && start < segment.end
        : segment.start < end && start < segment.end)
  );
}

/**
 * The paragraph text after an edit without the prompts it made controls show: the text of each
 * control that shows its prompt (`w:showingPlcHdr`, ECMA-376 §17.5.2.39) now and did not before.
 */
function withoutNewPrompts(
  before: OoxmlPart,
  after: OoxmlPart,
  paragraphId: string,
  shown: string
): string {
  const paragraph = findNode(after, paragraphId);
  if (!paragraph || paragraph.kind !== 'paragraph') return shown;
  const offsets = paragraphOffsetIndex(paragraph);
  const spans = contentControlsIn(paragraph).flatMap(({ node }) => {
    if (!contentControlPropertiesOf(node).showingPlaceholder) return [];
    const was = findNode(before, node.id);
    if (was && was.kind !== 'textValue' && contentControlPropertiesOf(was).showingPlaceholder)
      return [];
    const span = offsets.spanOf(node);
    return span ? [span] : [];
  });
  let text = shown;
  for (const span of spans.sort((a, b) => b.start - a.start))
    text = text.slice(0, span.start) + text.slice(span.end);
  return text;
}
