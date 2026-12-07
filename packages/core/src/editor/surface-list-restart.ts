// Restart and continue list numbering at the caret.
//
// A list is the set of paragraphs that name one `w:num` instance (`w:numId`, §17.9.18), and
// every instance over one definition shares one counter. "Restart" moves the caret item and
// the later items of its list to a NEW instance, which states a `w:lvlOverride` with a
// `w:startOverride` (§17.9.8, §17.9.26) and so counts again from the start value. "Continue"
// moves the caret item and the later items of its list to the list before it, so they count
// on from that list's last number.

import { validateTreeOp, type OoxmlPart, type TreeDocOp } from '@docx-editor.dev/core/store';
import type { ContentLockPolicy } from '../store/package/ooxml-edit.ts';
import type { ListMarkerRecord } from '@docx-editor.dev/core/layout';
import { MAX_LIST_START } from '../store/package/numbering-restart.ts';
import type { EditorCommand } from '@docx-editor.dev/core/contracts/editor';

/** The start value of a restarted list when the caller gives none. */
const DEFAULT_RESTART_AT = 1;

/** The largest start value a restart accepts: the bound of `w:start` in the layout index. */
export const MAX_RESTART_AT = MAX_LIST_START;

export const LIST_RESTART_REFUSAL = 'the paragraph is not a numbered list item';
export const LIST_ITEM_LOCKED_REFUSAL = 'a later item of the list is locked';
export const LIST_ONE_ITEM_REFUSAL = 'select one list item to change its numbering';
export const LIST_RESTART_VALUE_REFUSAL = `the start value must be a whole number from 0 to ${MAX_RESTART_AT}`;
export const LIST_RESTART_HEADING_REFUSAL =
  'the numbering of a heading style cannot restart at one paragraph';
export const LIST_RESTART_NO_OP_REFUSAL = 'the list already starts at that value here';
export const LIST_CONTINUE_REFUSAL = 'no earlier numbered list to continue';
export const LIST_CONTINUE_FIRST_ITEM_REFUSAL =
  'only the first item of a list can continue an earlier list';

/** Whether the editor supports a list command's arguments: the support table's answer. */
export function listCommandSupport(
  command: Extract<EditorCommand, { type: 'toggleList' | 'restartListNumbering' }>
): { supported: true; mutating: true } | { supported: false; reason: string } {
  if (command.type === 'toggleList') {
    return command.kind === 'bullet' || command.kind === 'ordered'
      ? { supported: true, mutating: true }
      : { supported: false, reason: `list kind '${command.kind}' is not supported` };
  }
  const startAt = command.startAt ?? DEFAULT_RESTART_AT;
  return Number.isInteger(startAt) && startAt >= 0 && startAt <= MAX_RESTART_AT
    ? { supported: true, mutating: true }
    : { supported: false, reason: LIST_RESTART_VALUE_REFUSAL };
}

export interface ListRestartDeps {
  /** The paragraphs of the active story, in document order. */
  order(): readonly string[];
  /** Lay out the whole story, so every later item has its marker. Writes call it; probes do not. */
  completeLayout(): void;
  /** The paragraph the caret is in, or null when the selection is not one caret. */
  caretParagraphId(): string | null;
  markerOf(paragraphId: string): ListMarkerRecord | null;
  /** Whether the level numbers headings: it links an outline paragraph style. */
  headingLevel(numId: string, level: number): boolean;
  /**
   * A new instance over the definition of `numId` that restarts `level` at `startAt`. It
   * lands on the package at once and stays after undo, as a new list definition does.
   */
  ensureRestartedListInstance(numId: string, level: number, startAt: number): string | null;
  /** Why the write would refuse these ops now, or null: a mode or table-of-contents sentence. */
  writeRefusal(ops: readonly TreeDocOp[]): string | null;
  /** The part of the open story, which every op is validated against. */
  storyPart(): OoxmlPart;
  readonly contentLockPolicy?: ContentLockPolicy | undefined;
  /** Apply the ops as one undo step, and answer whether they landed. */
  commitOps(ops: readonly TreeDocOp[]): boolean;
  publishRefusal?(reason: string): void;
}

export interface ListRestartMethods {
  restartListNumbering(startAt?: number): boolean;
  restartListNumberingRefusal(startAt?: number): string | null;
  continueListNumbering(): boolean;
  continueListNumberingRefusal(): string | null;
}

/** The ordered list item at the caret, with its place in the story order. */
interface CaretItem {
  readonly paragraphId: string;
  readonly index: number;
  readonly marker: ListMarkerRecord;
}

export function createSurfaceListRestart(deps: ListRestartDeps): ListRestartMethods {
  function caretItem(order: readonly string[]): CaretItem | null {
    const paragraphId = deps.caretParagraphId();
    if (paragraphId === null) return null;
    const index = order.indexOf(paragraphId);
    const marker = index === -1 ? null : deps.markerOf(paragraphId);
    if (!marker || marker.numFmt === 'bullet') return null;
    return { paragraphId, index, marker };
  }

  /** Whether an earlier paragraph of the story is an item of the list `numId`. */
  function hasEarlierItem(order: readonly string[], index: number, numId: string): boolean {
    for (let at = index - 1; at >= 0; at -= 1) {
      if (deps.markerOf(order[at]!)?.numId === numId) return true;
    }
    return false;
  }

  /** The nearest earlier numbered item of another list, or null. */
  function earlierList(order: readonly string[], item: CaretItem): ListMarkerRecord | null {
    for (let at = item.index - 1; at >= 0; at -= 1) {
      const marker = deps.markerOf(order[at]!);
      // A bullet sub-list between the two lists is not the list to continue.
      if (!marker || marker.numId === item.marker.numId || marker.numFmt === 'bullet') continue;
      return marker;
    }
    return null;
  }

  /** `setListNumbering` for the caret item and every later item of its list, to `numId`. */
  function moveOps(order: readonly string[], item: CaretItem, numId: string): TreeDocOp[] {
    const ops: TreeDocOp[] = [];
    for (let at = item.index; at < order.length; at += 1) {
      const paragraphId = order[at]!;
      const marker = deps.markerOf(paragraphId);
      if (marker?.numId !== item.marker.numId) continue;
      ops.push({ op: 'setListNumbering', paragraphId, numId, level: marker.level });
    }
    return ops;
  }

  function restartRefusal(order: readonly string[], startAt: number): string | null {
    if (!Number.isInteger(startAt) || startAt < 0 || startAt > MAX_RESTART_AT) {
      return LIST_RESTART_VALUE_REFUSAL;
    }
    const item = caretItem(order);
    if (!item)
      return deps.caretParagraphId() === null ? LIST_ONE_ITEM_REFUSAL : LIST_RESTART_REFUSAL;
    // A level linked to an outline style numbers headings; a restart at one heading would
    // separate it from the style that numbers the others.
    if (deps.headingLevel(item.marker.numId, item.marker.level)) {
      return LIST_RESTART_HEADING_REFUSAL;
    }
    if (restartIsNoOp(order, item, startAt)) return LIST_RESTART_NO_OP_REFUSAL;
    // Every moved item must take the write, or the gate would admit a restart that fails.
    return opsRefusal(moveOps(order, item, item.marker.numId));
  }

  /**
   * The checks a commit makes, without writing: the mode rules, then each op's structural and
   * content-lock validation against the open story ({@link LIST_ITEM_LOCKED_REFUSAL}).
   */
  function opsRefusal(ops: readonly TreeDocOp[]): string | null {
    const refusal = deps.writeRefusal(ops);
    if (refusal) return refusal;
    const part = deps.storyPart();
    const lockOptions = deps.contentLockPolicy ? { contentLockPolicy: deps.contentLockPolicy } : {};
    for (const op of ops) {
      if (validateTreeOp(part, op, lockOptions)) return LIST_ITEM_LOCKED_REFUSAL;
    }
    return null;
  }

  /** Whether the restart changes nothing: the first item of its list, already at `startAt`. */
  function restartIsNoOp(order: readonly string[], item: CaretItem, startAt: number): boolean {
    return item.marker.ordinal === startAt && !hasEarlierItem(order, item.index, item.marker.numId);
  }

  function continueTarget(
    order: readonly string[]
  ): { item: CaretItem; target: ListMarkerRecord } | string {
    const item = caretItem(order);
    if (!item)
      return deps.caretParagraphId() === null ? LIST_ONE_ITEM_REFUSAL : LIST_RESTART_REFUSAL;
    if (deps.headingLevel(item.marker.numId, item.marker.level)) {
      return LIST_RESTART_HEADING_REFUSAL;
    }
    // Only the first item of a list continues another: a later item already counts on.
    if (hasEarlierItem(order, item.index, item.marker.numId)) {
      return LIST_CONTINUE_FIRST_ITEM_REFUSAL;
    }
    const target = earlierList(order, item);
    if (!target) return LIST_CONTINUE_REFUSAL;
    return opsRefusal(moveOps(order, item, target.numId)) ?? { item, target };
  }

  return {
    restartListNumberingRefusal(startAt = DEFAULT_RESTART_AT) {
      return restartRefusal(deps.order(), startAt);
    },

    restartListNumbering(startAt = DEFAULT_RESTART_AT) {
      deps.completeLayout();
      const order = deps.order();
      const refusal = restartRefusal(order, startAt);
      if (refusal !== null) {
        deps.publishRefusal?.(refusal);
        return false;
      }
      const item = caretItem(order)!;
      // `restartRefusal` checked every moved item BEFORE the instance lands: the instance
      // outlives undo, so that a collaborator's item on it never names a missing one, and a
      // refused move must not leave it behind.
      const numId = deps.ensureRestartedListInstance(item.marker.numId, item.marker.level, startAt);
      if (numId === null) {
        deps.publishRefusal?.(LIST_RESTART_REFUSAL);
        return false;
      }
      return deps.commitOps(moveOps(order, item, numId));
    },

    continueListNumberingRefusal() {
      const found = continueTarget(deps.order());
      return typeof found === 'string' ? found : null;
    },

    continueListNumbering() {
      deps.completeLayout();
      const order = deps.order();
      const found = continueTarget(order);
      if (typeof found === 'string') {
        deps.publishRefusal?.(found);
        return false;
      }
      return deps.commitOps(moveOps(order, found.item, found.target.numId));
    },
  };
}
