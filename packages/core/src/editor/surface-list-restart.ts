// Restart and continue list numbering at the caret.
//
// A list is the set of paragraphs that name one `w:num` instance (`w:numId`, §17.9.18), and
// every instance over one definition shares one counter. "Restart" moves the caret item and
// the later items of its list to a NEW instance, which states a `w:lvlOverride` with a
// `w:startOverride` (§17.9.8, §17.9.26) and so counts again from the start value. "Continue"
// moves the caret item and the later items of its list to the list before it, so they count
// on from that list's last number. "Continue" with a value above that number advances the
// count: the items move to a new instance over the earlier list's definition, which starts
// at the value. "Set numbering value" is one of these two with a value.

import { validateTreeOp, type OoxmlPart, type TreeDocOp } from '@docx-editor.dev/core/store';
import type { ContentLockPolicy } from '../store/package/ooxml-edit.ts';
import type { ListMarkerRecord } from '@docx-editor.dev/core/layout';
import { formatNumFmt } from '@docx-editor.dev/core/layout';
import { MAX_LIST_START } from '../store/package/numbering-restart.ts';
import type {
  EditorCommand,
  ListMarkerFormat,
  ListNumberingValue,
} from '@docx-editor.dev/core/contracts/editor';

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
export const LIST_CONTINUE_VALUE_REFUSAL =
  'a continued list cannot number the item below the next number of the earlier list';

/** The refusals about the value a caller passed, which `can` reports as `invalidArgs`. */
export const LIST_VALUE_REFUSALS: ReadonlySet<string> = new Set([
  LIST_RESTART_VALUE_REFUSAL,
  LIST_CONTINUE_VALUE_REFUSAL,
]);

/** Whether the editor supports a list command's arguments: the support table's answer. */
export function listCommandSupport(
  command: Extract<
    EditorCommand,
    { type: 'toggleList' | 'restartListNumbering' | 'continueListNumbering' }
  >
):
  { supported: true; mutating: true } | { supported: false; reason: string; code?: 'invalidArgs' } {
  if (command.type === 'toggleList') {
    return command.kind === 'bullet' || command.kind === 'ordered'
      ? { supported: true, mutating: true }
      : { supported: false, reason: `list kind '${command.kind}' is not supported` };
  }
  const startAt =
    command.startAt ?? (command.type === 'restartListNumbering' ? DEFAULT_RESTART_AT : 0);
  return validStart(startAt)
    ? { supported: true, mutating: true }
    : { supported: false, reason: LIST_RESTART_VALUE_REFUSAL, code: 'invalidArgs' };
}

function validStart(startAt: number): boolean {
  return Number.isInteger(startAt) && startAt >= 0 && startAt <= MAX_RESTART_AT;
}

export interface ListRestartDeps {
  /** The paragraphs of the active story, in document order. */
  order(): readonly string[];
  /** Lay out the whole story, so every later item has its marker. Writes call it; probes do not. */
  completeLayout(): void;
  /** The paragraph the caret is in, or null when the selection is not one caret. */
  caretParagraphId(): string | null;
  markerOf(paragraphId: string): ListMarkerRecord | null;
  /**
   * The definition a level of `numId` counts on (its `w:abstractNum`, §17.9.1), the value the
   * level starts from, and the deepest higher level whose item restarts it, or null when the
   * level does not resolve. `restartAfter` follows `w:lvlRestart` (CT_DecimalNumber,
   * §17.9.10): by default the level above, and null when no level restarts it.
   */
  levelCount(
    numId: string,
    level: number
  ): { definition: string; start: number; restartAfter: number | null } | null;
  /**
   * Whether the level draws every number in decimal: `w:isLgl` (CT_OnOff, §17.9.4). The marker
   * then draws the item's own number in decimal, whatever the level's `w:numFmt`.
   */
  legalLevel(numId: string, level: number): boolean;
  /** Whether the level numbers headings: it links an outline paragraph style. */
  headingLevel(numId: string, level: number): boolean;
  /**
   * A new instance over the definition of `numId` that restarts `level` at `startAt`. It
   * lands on the package at once and stays after undo, as a new list definition does. With
   * `onlyLevel`, the other levels count on from the shared definition.
   */
  ensureRestartedListInstance(
    numId: string,
    level: number,
    startAt: number,
    onlyLevel?: boolean
  ): string | null;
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
  continueListNumbering(startAt?: number): boolean;
  continueListNumberingRefusal(startAt?: number): string | null;
  listNumberingValue(): ListNumberingValue | null;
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
      // A heading numbered through its style counts on the outline's counter: a list that
      // joined it would take the headings' numbers and shift every later heading.
      if (deps.headingLevel(marker.numId, marker.level)) continue;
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

  /**
   * The moves of an advanced continue. The items up to the next item that restarts the caret
   * item's level (`w:lvlRestart`, §17.9.10) take `advanced`, whose `w:startOverride` sets the
   * value. A level of that instance restarts at the override value each time, so from the
   * restarting item on, the items take `joined` and count from the level's own start.
   */
  function advanceOps(
    order: readonly string[],
    item: CaretItem,
    advanced: string,
    joined: string
  ): TreeDocOp[] {
    const restartAfter = deps.levelCount(joined, item.marker.level)?.restartAfter ?? null;
    let numId = advanced;
    const ops: TreeDocOp[] = [];
    for (let at = item.index; at < order.length; at += 1) {
      const paragraphId = order[at]!;
      const marker = deps.markerOf(paragraphId);
      if (marker?.numId !== item.marker.numId) continue;
      if (marker.level < item.marker.level && restartsLevel(restartAfter, marker.level)) {
        numId = joined;
      }
      ops.push({ op: 'setListNumbering', paragraphId, numId, level: marker.level });
    }
    return ops;
  }

  function restartRefusal(order: readonly string[], startAt: number): string | null {
    if (!validStart(startAt)) return LIST_RESTART_VALUE_REFUSAL;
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

  /** Why the numbering of the caret item cannot change at all, whatever the value. */
  function changeRefusal(order: readonly string[], item: CaretItem): string | null {
    if (deps.headingLevel(item.marker.numId, item.marker.level)) {
      return LIST_RESTART_HEADING_REFUSAL;
    }
    return opsRefusal(moveOps(order, item, item.marker.numId));
  }

  /**
   * The number the caret item takes when it joins the list `numId`, read off the numbers
   * layout drew. Every instance over one definition counts on one counter, so the nearest
   * earlier item of that definition decides: one at the item's level counts on from its
   * number, and one at a level that restarts the item's level (`w:lvlRestart`, §17.9.10)
   * starts it again at its start value. An item at a higher level that does not restart the
   * item's level, such as under `w:lvlRestart w:val="0"`, is passed over. The model marker
   * is then null: its prefix draws the higher number before that item, not the current one.
   */
  function continuedValue(
    order: readonly string[],
    item: CaretItem,
    numId: string
  ): { readonly next: number; readonly model: ListMarkerRecord | null } | null {
    const level = item.marker.level;
    const own = deps.levelCount(numId, level);
    if (!own) return null;
    let passedHigher = false;
    for (let at = item.index - 1; at >= 0; at -= 1) {
      const marker = deps.markerOf(order[at]!);
      if (!marker || deps.levelCount(marker.numId, marker.level)?.definition !== own.definition) {
        continue;
      }
      if (marker.level < level) {
        if (restartsLevel(own.restartAfter, marker.level)) {
          return { next: own.start, model: null };
        }
        passedHigher = true;
        continue;
      }
      if (marker.level === level && marker.ordinal !== undefined) {
        return { next: marker.ordinal + 1, model: passedHigher ? null : marker };
      }
    }
    return { next: own.start, model: null };
  }

  /** Whether the restart changes nothing: the first item of its list, already at `startAt`. */
  function restartIsNoOp(order: readonly string[], item: CaretItem, startAt: number): boolean {
    return item.marker.ordinal === startAt && !hasEarlierItem(order, item.index, item.marker.numId);
  }

  interface ContinuePlan {
    readonly item: CaretItem;
    readonly target: ListMarkerRecord;
    /** The number a plain continue gives the item. */
    readonly next: number;
    /** The earlier item at the same level of the joined list, whose marker the item copies. */
    readonly model: ListMarkerRecord | null;
  }

  function continueTarget(order: readonly string[], startAt?: number): ContinuePlan | string {
    if (startAt !== undefined && !validStart(startAt)) return LIST_RESTART_VALUE_REFUSAL;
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
    const continued = continuedValue(order, item, target.numId);
    if (continued === null) return LIST_CONTINUE_REFUSAL;
    const { next, model } = continued;
    if (startAt !== undefined && startAt < next) return LIST_CONTINUE_VALUE_REFUSAL;
    return opsRefusal(moveOps(order, item, target.numId)) ?? { item, target, next, model };
  }

  const legal = (marker: ListMarkerRecord) => deps.legalLevel(marker.numId, marker.level);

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

    continueListNumberingRefusal(startAt) {
      const found = continueTarget(deps.order(), startAt);
      return typeof found === 'string' ? found : null;
    },

    continueListNumbering(startAt) {
      deps.completeLayout();
      const order = deps.order();
      const found = continueTarget(order, startAt);
      if (typeof found === 'string') {
        deps.publishRefusal?.(found);
        return false;
      }
      const { item, target, next } = found;
      if (startAt === undefined || startAt === next) {
        return deps.commitOps(moveOps(order, item, target.numId));
      }
      // Advance: a new instance over the earlier list's definition, which shares its counter
      // and starts the item's level at `startAt` (§17.9.8, §17.9.26). The items take the
      // earlier list's formatting and skip the numbers between.
      const numId = deps.ensureRestartedListInstance(
        target.numId,
        item.marker.level,
        startAt,
        true
      );
      if (numId === null) {
        deps.publishRefusal?.(LIST_RESTART_REFUSAL);
        return false;
      }
      return deps.commitOps(advanceOps(order, item, numId, target.numId));
    },

    listNumberingValue() {
      const order = deps.order();
      const item = caretItem(order);
      if (!item || item.marker.ordinal === undefined) return null;
      const found = continueTarget(order);
      const model = typeof found === 'string' ? null : found.model;
      return {
        paragraphId: item.paragraphId,
        value: item.marker.ordinal,
        ...markerFormat(item.marker, item.marker.ordinal, legal(item.marker)),
        continueFormat:
          model?.ordinal === undefined || model === null
            ? null
            : markerFormat(model, model.ordinal, legal(model)),
        continueValue: typeof found === 'string' ? null : found.next,
        continueRefusal: typeof found === 'string' ? found : null,
        refusal: changeRefusal(order, item),
      };
    },
  };
}

/** Whether an item at `higher` restarts a level whose `restartAfter` this is. */
function restartsLevel(restartAfter: number | null, higher: number): boolean {
  return restartAfter !== null && higher <= restartAfter;
}

/**
 * A marker's format around its own number, so a preview draws "3.7." for "3.6." at 7. A legal
 * level (`w:isLgl`, §17.9.4) draws its own number in decimal, so the format is `decimal`
 * there, except for `bullet` and `none`, which draw no number.
 */
function markerFormat(marker: ListMarkerRecord, ordinal: number, legal: boolean): ListMarkerFormat {
  const numFmt =
    legal && marker.numFmt !== 'bullet' && marker.numFmt !== 'none' ? 'decimal' : marker.numFmt;
  const own = formatNumFmt(numFmt, ordinal);
  const at = own === '' ? -1 : marker.text.lastIndexOf(own);
  return {
    numFmt,
    markerPrefix: at === -1 ? '' : marker.text.slice(0, at),
    markerSuffix: at === -1 ? '' : marker.text.slice(at + own.length),
  };
}
