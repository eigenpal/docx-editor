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
import { formatNumFmt, type ListMarkerRecord } from '@docx-editor.dev/core/layout';
import { MAX_LIST_START } from '../store/package/numbering-restart.ts';
import type {
  EditorCommand,
  ListMarkerFormat,
  ListNumberingValue,
} from '@docx-editor.dev/core/contracts/editor';

/** The start value of a restarted list when the caller gives none. */
const DEFAULT_RESTART_AT = 1;

/** The largest start value a restart accepts: the editor's limit for `w:start` (§17.9.25). */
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
export const LIST_CONTINUE_UNKNOWN_REFUSAL =
  'the next number of the earlier list is not known here';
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
   * The list items layout counted in the story, in order, with the numbers each drew with. It
   * holds the items a hidden paragraph mark keeps off the page, which still count. Null when
   * the count is not known here: a header, footer, or note story counts on from the stories
   * before it, so its drawn markers stand in.
   */
  countedItems(): readonly CountedListItem[] | null;
  /**
   * How an item of `numId` at `level` draws its own number, with `values` for the numbers of
   * the other levels: the marker text before and after that number (§17.9.11).
   */
  markerFormat(numId: string, level: number, values: readonly number[]): ListMarkerFormat;
  /**
   * How an item of `numId` at `level` draws its own number when it comes after the `earlier`
   * markers of the story: the marker text before and after that number, from the level's
   * `w:lvlText` (§17.9.11) and the counters layout counts. A legal level (`w:isLgl`, §17.9.4)
   * draws it in `decimal`. Null when the level does not resolve.
   */
  markerFormatAfter(
    earlier: readonly EarlierItem[],
    numId: string,
    level: number
  ): ListMarkerFormat | null;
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

/** A list item as layout counted it. */
export interface CountedListItem {
  readonly paragraphId: string;
  readonly numId: string;
  readonly level: number;
  readonly numFmt: string;
  /** The number of the item at its own level; absent for a bullet. */
  readonly ordinal?: number;
  /** The numbers of every level the item drew with. */
  readonly counters?: readonly number[];
}

/** An item before the caret item: counted by layout, or read off a drawn marker. */
export type EarlierItem = Pick<CountedListItem, 'numId' | 'level' | 'ordinal' | 'counters'>;

/** The list items of the story before and from the caret item, and the caret item as counted. */
interface StoryItems {
  readonly before: readonly CountedListItem[];
  /** The caret item and the items after it. */
  readonly after: readonly CountedListItem[];
  /** The caret item as layout counted it, or null when the items are the drawn markers. */
  readonly own: CountedListItem | null;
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

  /**
   * The list items of the story around the caret item, in order: layout's count when it holds
   * the item, so a paragraph that a hidden mark keeps off the page still counts, or else the
   * drawn markers. `after` starts with the caret item.
   */
  function storyItems(order: readonly string[], item: CaretItem): StoryItems {
    const counted = deps.countedItems();
    const at = counted?.findIndex((entry) => entry.paragraphId === item.paragraphId) ?? -1;
    if (counted && at !== -1) {
      return { before: counted.slice(0, at), after: counted.slice(at), own: counted[at]! };
    }
    const before: CountedListItem[] = [];
    const after: CountedListItem[] = [];
    for (let index = 0; index < order.length; index += 1) {
      const paragraphId = order[index]!;
      const marker = deps.markerOf(paragraphId);
      if (!marker) continue;
      (index < item.index ? before : after).push({
        paragraphId,
        numId: marker.numId,
        level: marker.level,
        numFmt: marker.numFmt,
        ...(marker.ordinal !== undefined ? { ordinal: marker.ordinal } : {}),
      });
    }
    return { before, after, own: null };
  }

  /** Whether an earlier item of the story is an item of the list `numId`. */
  function hasEarlierItem(items: StoryItems, numId: string): boolean {
    return items.before.some((entry) => entry.numId === numId);
  }

  /** The nearest earlier numbered item of another list, or null. */
  function earlierList(items: StoryItems, item: CaretItem): CountedListItem | null {
    for (let at = items.before.length - 1; at >= 0; at -= 1) {
      const marker = items.before[at]!;
      // A bullet sub-list between the two lists is not the list to continue.
      if (marker.numId === item.marker.numId || marker.numFmt === 'bullet') continue;
      // A heading numbered through its style counts on the outline's counter: a list that
      // joined it would take the headings' numbers and shift every later heading.
      if (deps.headingLevel(marker.numId, marker.level)) continue;
      return marker;
    }
    return null;
  }

  /**
   * `setListNumbering` for the caret item and the later items of its list before `end` (an
   * index in `items.after`), to `numId`.
   */
  function moveOps(
    items: StoryItems,
    item: CaretItem,
    numId: string,
    end = items.after.length
  ): TreeDocOp[] {
    const ops: TreeDocOp[] = [];
    for (let at = 0; at < end; at += 1) {
      const marker = items.after[at]!;
      if (marker.numId !== item.marker.numId) continue;
      ops.push({
        op: 'setListNumbering',
        paragraphId: marker.paragraphId,
        numId,
        level: marker.level,
      });
    }
    return ops;
  }

  /**
   * The moves of a restart or an advanced continue. The items up to the next item that
   * restarts the caret item's level (`w:lvlRestart`, §17.9.10) take `advanced`, whose
   * `w:startOverride` sets the value. A level of that instance restarts at the override value
   * each time, so from the restarting item on, the items take `joined` and count from the
   * level's own start. An item already on its target takes no op.
   */
  function splitMoveOps(
    items: StoryItems,
    item: CaretItem,
    advanced: string,
    joined: string
  ): TreeDocOp[] {
    const end = splitEnd(items, item, joined);
    const ops: TreeDocOp[] = [];
    items.after.forEach((marker, at) => {
      if (marker.numId !== item.marker.numId) return;
      const numId = at < end ? advanced : joined;
      if (numId !== marker.numId) {
        ops.push({
          op: 'setListNumbering',
          paragraphId: marker.paragraphId,
          numId,
          level: marker.level,
        });
      }
    });
    return ops;
  }

  /**
   * Where the moved range of a sub-level ends, as an index in `items.after`: the next item at a
   * higher level that restarts the item's level (`w:lvlRestart`, §17.9.10) on the counter the
   * moved items count on. That is an item over the definition of `joined`, of any `w:num`, or
   * an item of the caret item's own list, which moves to `joined` too.
   */
  function splitEnd(items: StoryItems, item: CaretItem, joined: string): number {
    const level = item.marker.level;
    const own = deps.levelCount(joined, level);
    if (!own) return items.after.length;
    for (let at = 1; at < items.after.length; at += 1) {
      const marker = items.after[at]!;
      if (marker.level >= level || !restartsLevel(own.restartAfter, marker.level)) continue;
      if (
        marker.numId === item.marker.numId ||
        deps.levelCount(marker.numId, marker.level)?.definition === own.definition
      ) {
        return at;
      }
    }
    return items.after.length;
  }

  /** The restart's moves, for the checks before the new instance exists. */
  function restartRange(items: StoryItems, item: CaretItem): TreeDocOp[] {
    return moveOps(items, item, item.marker.numId, splitEnd(items, item, item.marker.numId));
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
    const items = storyItems(order, item);
    if (restartIsNoOp(items, item, startAt)) return LIST_RESTART_NO_OP_REFUSAL;
    // Every moved item must take the write, or the gate would admit a restart that fails.
    return opsRefusal(restartRange(items, item));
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
  function changeRefusal(items: StoryItems, item: CaretItem): string | null {
    if (deps.headingLevel(item.marker.numId, item.marker.level)) {
      return LIST_RESTART_HEADING_REFUSAL;
    }
    // The restart moves the fewest items: when one of them is locked, no change can land.
    return opsRefusal(restartRange(items, item));
  }

  /**
   * The number the caret item takes when it joins the list `numId`. Every instance over one
   * definition counts on one counter, so the nearest earlier item of that definition decides:
   * one at the item's level counts on from its number, and one at a level that restarts the
   * item's level (`w:lvlRestart`, §17.9.10) starts it again at its start value. An item at a
   * higher level that does not restart the item's level, such as under `w:lvlRestart
   * w:val="0"`, is passed over.
   */
  function continuedValue(items: StoryItems, item: CaretItem, numId: string): number | null {
    const level = item.marker.level;
    const own = deps.levelCount(numId, level);
    if (!own) return null;
    for (let at = items.before.length - 1; at >= 0; at -= 1) {
      const marker = items.before[at]!;
      if (deps.levelCount(marker.numId, marker.level)?.definition !== own.definition) continue;
      if (marker.level < level) {
        if (restartsLevel(own.restartAfter, marker.level)) return own.start;
        continue;
      }
      if (marker.level === level && marker.ordinal !== undefined) return marker.ordinal + 1;
    }
    // A story that layout does not count here, such as a header, counts on from the stories
    // before it, so with no item to count from, the value is not known.
    return items.own ? own.start : null;
  }

  /** The nearest earlier item over the definition of `numId`, at any level, or null. */
  function nearestOfDefinition(items: StoryItems, numId: string): EarlierItem | null {
    const definition = deps.levelCount(numId, 0)?.definition;
    for (let at = items.before.length - 1; at >= 0; at -= 1) {
      const marker = items.before[at]!;
      if (deps.levelCount(marker.numId, marker.level)?.definition === definition) return marker;
    }
    return null;
  }

  /** Whether the restart changes nothing: the first item of its list, already at `startAt`. */
  function restartIsNoOp(items: StoryItems, item: CaretItem, startAt: number): boolean {
    if (item.marker.ordinal !== startAt) return false;
    // The first item of its level since the level last restarted: no earlier item over the
    // definition at the level, before a higher item that restarts it (`w:lvlRestart`).
    const level = item.marker.level;
    const own = deps.levelCount(item.marker.numId, level);
    const firstOfList = !hasEarlierItem(items, item.marker.numId);
    // The first item of an instance that starts its own count, such as a restarted list.
    if (!own || (firstOfList && startAt === own.start)) return firstOfList;
    for (let at = items.before.length - 1; at >= 0; at -= 1) {
      const marker = items.before[at]!;
      if (deps.levelCount(marker.numId, marker.level)?.definition !== own.definition) continue;
      if (marker.level === level) return false;
      if (marker.level < level && restartsLevel(own.restartAfter, marker.level)) return true;
    }
    return true;
  }

  interface ContinuePlan {
    readonly item: CaretItem;
    readonly items: StoryItems;
    readonly target: CountedListItem;
    /**
     * The number a plain continue gives the item, or null when it is not known here: a story
     * that counts on from other stories, with no item to count from.
     */
    readonly next: number | null;
  }

  function continueTarget(order: readonly string[], startAt?: number): ContinuePlan | string {
    if (startAt !== undefined && !validStart(startAt)) return LIST_RESTART_VALUE_REFUSAL;
    const item = caretItem(order);
    if (!item)
      return deps.caretParagraphId() === null ? LIST_ONE_ITEM_REFUSAL : LIST_RESTART_REFUSAL;
    if (deps.headingLevel(item.marker.numId, item.marker.level)) {
      return LIST_RESTART_HEADING_REFUSAL;
    }
    const items = storyItems(order, item);
    // Only the first item of a list continues another: a later item already counts on.
    if (hasEarlierItem(items, item.marker.numId)) return LIST_CONTINUE_FIRST_ITEM_REFUSAL;
    const target = earlierList(items, item);
    if (!target) return LIST_CONTINUE_REFUSAL;
    if (!deps.levelCount(target.numId, item.marker.level)) return LIST_CONTINUE_REFUSAL;
    const next = continuedValue(items, item, target.numId);
    // Without a known next number, a plain continue still runs, but no value can be checked.
    if (next === null && startAt !== undefined) return LIST_CONTINUE_UNKNOWN_REFUSAL;
    if (startAt !== undefined && next !== null && startAt < next) {
      return LIST_CONTINUE_VALUE_REFUSAL;
    }
    return opsRefusal(moveOps(items, item, target.numId)) ?? { item, items, target, next };
  }

  /**
   * How the caret item draws its number, and how it draws it after a continue, or null for
   * no preview. Layout's counted numbers give both exactly. Without them, the numbers are
   * counted again from the drawn markers, and a format that does not draw the item's own
   * marker is no preview: a field or a hidden item counted a number the markers do not show.
   */
  function previewFormats(
    items: StoryItems,
    item: CaretItem,
    target: CountedListItem | null
  ): { readonly own: ListMarkerFormat; readonly continued: ListMarkerFormat | null } {
    const { before, own } = items;
    const level = item.marker.level;
    const continuedFrom = target ? nearestOfDefinition(items, target.numId) : null;
    const format = own?.counters
      ? deps.markerFormat(item.marker.numId, level, own.counters)
      : deps.markerFormatAfter(before, item.marker.numId, level);
    const continued = !target
      ? null
      : own
        ? continuedFrom?.counters
          ? deps.markerFormat(target.numId, level, continuedFrom.counters)
          : null
        : deps.markerFormatAfter(before, target.numId, level);
    if (!format || !drawsMarker(format, item.marker)) return { own: NO_NUMBER, continued: null };
    return { own: format, continued };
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
      const items = storyItems(order, item);
      // `restartRefusal` checked every moved item BEFORE the instance lands: the instance
      // outlives undo, so that a collaborator's item on it never names a missing one, and a
      // refused move must not leave it behind.
      const numId = deps.ensureRestartedListInstance(item.marker.numId, item.marker.level, startAt);
      if (numId === null) {
        deps.publishRefusal?.(LIST_RESTART_REFUSAL);
        return false;
      }
      // A sub-level restarts again under each later higher item, at the new instance's start
      // value, so the items from the next one on stay in their list.
      return deps.commitOps(splitMoveOps(items, item, numId, item.marker.numId));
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
      const { item, items, target, next } = found;
      if (startAt === undefined || startAt === next) {
        return deps.commitOps(moveOps(items, item, target.numId));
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
      return deps.commitOps(splitMoveOps(items, item, numId, target.numId));
    },

    listNumberingValue() {
      const order = deps.order();
      const item = caretItem(order);
      if (!item || item.marker.ordinal === undefined) return null;
      const found = continueTarget(order);
      const items = typeof found === 'string' ? storyItems(order, item) : found.items;
      const formats = previewFormats(items, item, typeof found === 'string' ? null : found.target);
      return {
        paragraphId: item.paragraphId,
        value: item.marker.ordinal,
        ...formats.own,
        continueFormat: formats.continued,
        continueValue: typeof found === 'string' ? null : found.next,
        continueRefusal:
          typeof found === 'string'
            ? found
            : found.next === null
              ? LIST_CONTINUE_UNKNOWN_REFUSAL
              : null,
        refusal: changeRefusal(items, item),
      };
    },
  };
}

/** Whether an item at `higher` restarts a level whose `restartAfter` this is. */
function restartsLevel(restartAfter: number | null, higher: number): boolean {
  return restartAfter !== null && higher <= restartAfter;
}

/** Whether `format` at the marker's own number draws the marker's text. */
function drawsMarker(format: ListMarkerFormat, marker: ListMarkerRecord): boolean {
  if (marker.ordinal === undefined) return false;
  const own = formatNumFmt(format.numFmt, marker.ordinal);
  if (own === '') return false;
  // In All Markup, a number that tracked changes move draws the Original and Proposed numbers
  // (`ListMarkerRecord.change`), not the counted one. The format draws the marker when it
  // draws one of those sides.
  if (marker.change) {
    return [marker.change.removed, marker.change.added].some(
      (side) =>
        side !== undefined &&
        side.length > format.markerPrefix.length + format.markerSuffix.length &&
        side.startsWith(format.markerPrefix) &&
        side.endsWith(format.markerSuffix)
    );
  }
  return format.markerPrefix + own + format.markerSuffix === marker.text;
}

/** The format of a marker that draws no number of its own. */
const NO_NUMBER: ListMarkerFormat = { numFmt: 'none', markerPrefix: '', markerSuffix: '' };
