// What an untracked deletion does with the inline content controls it covers.
//
// An inline control (`w:sdt`, CT_SdtRun, ECMA-376 §17.5.2.31) has a boundary at each end of its
// content (`w:sdtContent`, §17.5.2.36). A deletion takes the control only when it reaches past
// both boundaries: past the content on each side, or across a paragraph mark on that side. A
// deletion that holds all of the content but stays inside one boundary takes only the content;
// the control stays and shows its prompt (`w:showingPlcHdr`, §17.5.2.39). Each such control
// loses its content in a deletion of its own, so the store shows each control's prompt, not only
// the prompt of the control where the deletion starts.
//
// A checkbox or a picture control goes whole whenever the deletion holds all of it: its glyph or
// its picture is the whole control, and it has no prompt to show.
//
// A control inside a control that the deletion holds whole gets no op of its own: the outer
// control's action takes it too.
//
// A control that already shows its prompt follows the prompt rule: the editor applies it before
// this plan (`surface-prompt-deletion.ts`), so it passes `prompts: 'skip'`; the automation API
// passes `prompts: 'remove'`, and the prompt goes with the control when the deletion holds all of
// it and more. Text that replaces the deletion passes `prompts: 'replace'`: a prompt that the
// deletion starts at takes that text, so only a prompt past the start goes with its control.
//
// Locks (`w:lock`, CT_Lock, §17.5.2.23):
// - `contentLocked` and `sdtContentLocked`: the content cannot be edited. A deletion past both
//   boundaries asks to remove the control: the store allows that for `contentLocked` and
//   refuses it for `sdtContentLocked`. Any other deletion that holds the content refuses,
//   except an editor selection (`lockedSelection`): a selection that holds the whole content
//   asks to remove the control, also when it ends at a boundary. The editor shows such a
//   selection as holding the control whole, and the control can be deleted only entirely
//   (`ST_Lock`, §17.18.49).
// - `sdtLocked`: the control cannot be removed. A deletion past both of its boundaries asks to
//   remove it, and the store refuses the whole edit.

import {
  contentControlPropertiesOf,
  contentControlsIn,
  type ContentControlEntry,
  lockForbidsEdit,
  resolveContentControlLock,
} from '../package/content-control-nodes.ts';
import { findNode } from '../package/ooxml-edit.ts';
import type { OoxmlParagraphNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { enclosingContentControls } from './tree-op-content-controls.ts';
import { isShowingInlinePlaceholder } from './tree-op-nodes.ts';
import { paragraphOffsetIndex } from './tree-op-segments.ts';
import type { TreeDocOp } from './tree-op-types.ts';

/** One paragraph's piece of a deletion. */
export interface DeletionPiece {
  readonly paragraphId: string;
  readonly start: number;
  readonly end: number;
  /** The deletion continues before `start`, across the paragraph mark before it. */
  readonly continuesBefore?: boolean;
  /** The deletion continues after `end`, across this paragraph's mark. */
  readonly continuesAfter?: boolean;
}

type Action = 'remove' | 'empty';

interface Chosen {
  readonly entry: ContentControlEntry;
  readonly span: { readonly start: number; readonly end: number };
  readonly action: Action;
}

/**
 * The ops that delete `piece` when it covers all of at least one inline control's content
 * and that control needs more than a text deletion: it goes as a node (`remove`), or loses its
 * content in a deletion of its own (`empty`). The text between such controls goes as text. Ops
 * run from the end of the piece back, so no op shifts the offsets of the ops after it. Null
 * when a plain text deletion of the piece is already right.
 */
export function coveredControlDeleteOps(
  part: OoxmlPart,
  piece: DeletionPiece,
  options: {
    readonly prompts?: 'skip' | 'remove' | 'replace';
    /**
     * The piece is the editor's selection. A locked control whose whole content it holds goes
     * as a node, also when the piece stops at one of its boundaries: the editor shows such a
     * selection as holding the control, and a first press next to the control selects it so.
     */
    readonly lockedSelection?: boolean;
  } = {}
): TreeDocOp[] | null {
  const { paragraphId, start, end } = piece;
  const paragraph = findNode(part, paragraphId);
  if (!paragraph || paragraph.kind !== 'paragraph' || start >= end) return null;
  const entries = contentControlsIn(paragraph);
  if (entries.length === 0) return null;
  const offsets = paragraphOffsetIndex(paragraph);
  const held = (span: { start: number; end: number } | null | undefined) =>
    !!span && span.start < span.end && start <= span.start && span.end <= end;
  const heldControls = new Set(
    entries.filter((entry) => held(offsets.spanOf(entry.node))).map((entry) => entry.node)
  );
  const chosen: Chosen[] = [];
  for (const entry of entries) {
    const span = offsets.spanOf(entry.node);
    if (!span || !held(span)) continue;
    // A control inside a held control goes with it: the outer control's own action decides.
    if (entry.ancestors.some((ancestor) => heldControls.has(ancestor))) continue;
    const lock = resolveContentControlLock(
      enclosingContentControls(part, entry.node.id).map(
        (control) => contentControlPropertiesOf(control).lock
      )
    );
    const properties = contentControlPropertiesOf(entry.node);
    const before = start < span.start || piece.continuesBefore === true;
    const after = span.end < end || piece.continuesAfter === true;
    const prompt = isShowingInlinePlaceholder(entry.node) && !lockForbidsEdit(lock);
    if (prompt && (options.prompts ?? 'skip') === 'skip') continue;
    let action: Action | null;
    if (prompt) action = before || (after && options.prompts === 'remove') ? 'remove' : null;
    // Locked content goes only with the control: inside a boundary, the text deletion over
    // it refuses.
    else if (lockForbidsEdit(lock)) {
      action = (before && after) || options.lockedSelection === true ? 'remove' : null;
    } else if (properties.type === 'checkbox' || properties.type === 'picture') action = 'remove';
    else if (before && after) action = 'remove';
    else if (before || after) action = 'empty';
    else action = null; // Exactly the content: the text deletion empties it, and it shows its prompt.
    if (action) chosen.push({ entry, span, action });
  }
  const outermost = chosen.sort((a, b) => b.span.start - a.span.start);
  if (outermost.length === 0) return null;
  const ops: TreeDocOp[] = [];
  let at = end;
  for (const { entry, span, action } of outermost) {
    if (span.end < at) ops.push({ op: 'deleteText', paragraphId, start: span.end, end: at });
    ops.push(
      action === 'remove'
        ? { op: 'removeContentControl', controlId: entry.node.id, keepContent: false }
        : { op: 'deleteText', paragraphId, start: span.start, end: span.end }
    );
    at = span.start;
  }
  if (start < at) ops.push({ op: 'deleteText', paragraphId, start, end: at });
  return ops;
}

/**
 * Whether `ops`, which delete `[start, end)` of `paragraph`, leave a control there without its
 * content. That control stays and shows its placeholder (`w:showingPlcHdr`, §17.5.2.39). A
 * temporary control (`w:temporary`, §17.5.2.43) goes with its content, and a control that holds
 * nothing else then shows no placeholder. With `takesText`, the control must also take the text
 * that replaces the deletion: one that a temporary control holds after other content does not,
 * because the text goes where the temporary control started.
 */
export function leavesEmptiedControl(
  paragraph: OoxmlParagraphNode,
  ops: readonly TreeDocOp[],
  start: number,
  end: number,
  takesText = false
): boolean {
  const offsets = paragraphOffsetIndex(paragraph);
  const entries = contentControlsIn(paragraph);
  const temporary = entries.filter(({ node }) => contentControlPropertiesOf(node).temporary);
  return entries.some(({ node, ancestors }) => {
    const span = offsets.spanOf(node);
    if (!span || span.start === span.end || span.start < start || end < span.end) return false;
    const goes = temporary.some((entry) => {
      if (entry.node === node) return true;
      const holder =
        takesText && ancestors.includes(entry.node) ? offsets.spanOf(entry.node) : null;
      if (holder && start <= holder.start && holder.start < span.start && holder.end <= end)
        return true;
      const held = entry.ancestors.includes(node) ? offsets.spanOf(entry.node) : null;
      return held?.start === span.start && held.end === span.end;
    });
    if (goes) return false;
    return !ops.some(
      (op) =>
        op.op === 'removeContentControl' &&
        (op.controlId === node.id ||
          (op.keepContent === false && ancestors.some(({ id }) => id === op.controlId)))
    );
  });
}
