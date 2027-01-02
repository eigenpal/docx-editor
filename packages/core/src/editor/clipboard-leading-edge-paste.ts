// A multi-line plain-text paste at the leading edge of an inline content control (editor seam).
//
// An inline `w:sdt` (CT_SdtRun, ECMA-376 Part 1, §17.5.2.31) holds runs, never a paragraph
// mark, so a paragraph break inside it would leave two controls with one `w:id` (§17.5.2.18),
// and the store refuses it (`indivisible-content`). The plain lane writes the joined lines with
// one insert and then splits at each line end. At the leading edge of a text control, the
// insert joins the control, as a keystroke there does, so the first split
// lands inside the control and the whole paste is refused. At a trailing edge the insert lands
// after the control, so that case needs nothing here.
//
// So the paste is written in another order, in the same one transaction. The last line goes
// first, where a keystroke at this caret goes: into the control, or beside a locked control
// nested at the same edge. Then the paragraph splits
// at the control's outer edge, which lands before the control, and the other lines go into the
// paragraph before it and split there. Each split copies the paragraph properties, and the text
// keeps its spaces and tabs, as the plain lane does everywhere else.

import type { OoxmlPart, TreeDocOp } from '@docx-editor.dev/core/store';
import { findNode } from '../store/package/ooxml-edit.ts';
import type { InlineInsertionBias } from '../store/store/text-edit-op-types.ts';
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
 * The outermost inline content control that starts at `caret` and that an unowned insert there
 * joins, or null. A split at its edge lands outside every control.
 */
export function leadingControlAt(part: OoxmlPart, caret: Caret): string | null {
  const paragraph = findNode(part, caret.paragraphId) ?? null;
  if (!isParagraph(paragraph)) return null;
  const offsets = paragraphOffsetIndex(paragraph);
  for (const id of insertionDestination(paragraph, caret.offset, null).path) {
    const node = findNode(part, id);
    if (node?.kind === 'contentControl' && offsets.spanOf(node)?.start === caret.offset) return id;
  }
  return null;
}

/**
 * The ops of a plain paste of `lines` (two or more) at `caret`, the leading edge of an inline
 * control that {@link leadingControlAt} found: the last line where a keystroke at the caret
 * goes, a split at the control's edge, and the other lines before it. `owner` is the control
 * that owns a keystroke at the caret, so a tracked last line lands in it too. `bias` is the side
 * of the other lines beside a prompt that ends at the caret.
 *
 * `formatOps` are the armed format and typed direction writes over the joined text, at the
 * offsets the plain lane gives it before any split. Each goes with the line it covers: the
 * last line's part right after that line, the other lines' part right after them.
 */
export function leadingEdgePasteOps(
  caret: Caret,
  lines: readonly string[],
  formatOps: readonly TreeDocOp[] = [],
  owner?: string,
  bias?: InlineInsertionBias
): TreeDocOp[] {
  const { paragraphId, offset } = caret;
  const last = lines[lines.length - 1]!;
  const head = lines.slice(0, -1);
  const joined = head.join('');
  const ops: TreeDocOp[] = [];
  if (last.length > 0) {
    const inside = owner === undefined ? {} : { inside: owner };
    ops.push({ op: 'insertText', paragraphId, offset, text: last, ...inside });
    ops.push(...formatWithin(formatOps, paragraphId, offset + joined.length, last.length, offset));
  }
  ops.push({ op: 'splitParagraphMany', paragraphId, offsets: [offset] });
  if (joined.length > 0) {
    ops.push({ op: 'insertText', paragraphId, offset, text: joined, ...(bias ? { bias } : {}) });
    ops.push(...formatWithin(formatOps, paragraphId, offset, joined.length, offset));
  }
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

/** The parts of the run writes that fall in `[from, from + length)`, moved to start at `to`. */
function formatWithin(
  formatOps: readonly TreeDocOp[],
  paragraphId: string,
  from: number,
  length: number,
  to: number
): TreeDocOp[] {
  const out: TreeDocOp[] = [];
  for (const op of formatOps) {
    if (op.op !== 'setRunProperties' || op.paragraphId !== paragraphId) continue;
    const start = Math.max(op.start, from);
    const end = Math.min(op.end, from + length);
    if (start < end) out.push({ ...op, start: start - from + to, end: end - from + to });
  }
  return out;
}
