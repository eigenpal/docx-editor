// A multi-line plain-text paste at the leading edge of an inline content control (editor seam).
//
// An inline `w:sdt` (CT_SdtRun, ECMA-376 Part 1, §17.5.2.31) holds runs, never a paragraph
// mark, so a paragraph break inside it would leave two controls with one `w:id` (§17.5.2.18),
// and the store refuses it (`indivisible-content`). The plain lane writes the joined lines with
// one insert and then splits at each line end. At the leading edge of a text control with no
// run before it, the insert joins the control, as a keystroke there does, so the first split
// lands inside the control and the whole paste is refused. At a trailing edge the insert lands
// after the control, so that case needs nothing here.
//
// So the paste is written in another order, in the same one transaction. The last line goes
// into the control first, where a one-line paste at this caret goes. Then the paragraph splits
// at the control's outer edge, which lands before the control, and the other lines go into the
// paragraph before it and split there. Each split copies the paragraph properties, and the text
// keeps its spaces and tabs, as the plain lane does everywhere else.

import type { OoxmlPart, TreeDocOp } from '@docx-editor.dev/core/store';
import { findNode } from '../store/package/ooxml-edit.ts';
import {
  insertionDestination,
  isParagraph,
  paragraphOffsetIndex,
} from '../store/store/tree-op-segments.ts';

/** The caret of a collapsed selection, as the clipboard lane reads it. */
interface Caret {
  readonly paragraphId: string;
  readonly offset: number;
}

/**
 * The inline content control that starts at `caret` and that an unowned insert there would
 * join, or null. The outermost one, so a split at its edge lands outside every control.
 */
export function leadingControlAt(part: OoxmlPart, caret: Caret): string | null {
  const paragraph = findNode(part, caret.paragraphId) ?? null;
  if (!isParagraph(paragraph)) return null;
  const offsets = paragraphOffsetIndex(paragraph);
  let outermost: string | null = null;
  for (const id of insertionDestination(paragraph, caret.offset, null).path) {
    const node = findNode(part, id);
    if (node?.kind === 'contentControl' && offsets.spanOf(node)?.start === caret.offset) {
      outermost ??= id;
    }
  }
  return outermost;
}

/**
 * The ops of a plain paste of `lines` (two or more) at `caret`, the leading edge of the inline
 * control `controlId`: the last line into the control, a split at the control's edge, and the
 * other lines before it.
 */
export function leadingEdgePasteOps(
  caret: Caret,
  lines: readonly string[],
  controlId: string
): TreeDocOp[] {
  const { paragraphId, offset } = caret;
  const last = lines[lines.length - 1]!;
  const head = lines.slice(0, -1);
  const ops: TreeDocOp[] = [];
  if (last.length > 0) {
    ops.push({ op: 'insertText', paragraphId, offset, text: last, inside: controlId });
  }
  ops.push({ op: 'splitParagraphMany', paragraphId, offsets: [offset] });
  const joined = head.join('');
  if (joined.length > 0) ops.push({ op: 'insertText', paragraphId, offset, text: joined });
  const boundaries: number[] = [];
  let consumed = 0;
  for (const line of head.slice(0, -1)) {
    consumed += line.length;
    boundaries.push(offset + consumed);
  }
  if (boundaries.length > 0)
    ops.push({ op: 'splitParagraphMany', paragraphId, offsets: boundaries });
  return ops;
}
