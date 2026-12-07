// The "Set numbering value" dialog model that the React and Vue dialogs share.
//
// The dialog sets the number of the numbered list item at the caret in one of two ways.
// "Start new list" runs `restartListNumbering`: the item and the later items of its list move
// to a new `w:num` with a `w:startOverride` (ECMA-376 §17.9.15, §17.9.8, §17.9.26). "Continue
// from previous list" runs `continueListNumbering`: the items join the earlier list
// (`w:numId`, §17.9.18), and a value above the next number of that list advances the count.

import type { CanResult, EditorCommand, ListNumberingValue } from '../contracts/editor.ts';
import { formatNumFmt } from '@docx-editor.dev/core/layout';
import {
  LIST_RESTART_NO_OP_REFUSAL,
  LIST_RESTART_REFUSAL,
  MAX_RESTART_AT,
} from './surface-list-restart.ts';

/** How a "Set numbering value" dialog sets the value. @public */
export type NumberingValueMode = 'restart' | 'continue';

/** The draft of a "Set numbering value" dialog, as typed. @public */
export interface NumberingValueDraft {
  /** Start a new list at the value, or continue the earlier list and advance it to the value. */
  readonly mode: NumberingValueMode;
  /** The number, as typed. */
  readonly value: string;
  /**
   * True while the draft is the one the dialog opened with and the user has not changed it.
   * OK on it only closes the dialog: it writes no `w:num` and adds no undo step. While it is
   * true, a dialog shows {@link initialNumberingValueDraft} of the live read, so a peer's edit
   * that renumbers the item moves the shown number too.
   */
  readonly unchanged?: boolean;
}

/** The largest value the dialog takes: the editor's limit for `w:start` (§17.9.25). @public */
export const NUMBERING_VALUE_MAX = MAX_RESTART_AT;

/**
 * The draft a dialog opens with: a new list at the item's own number, or at
 * {@link NUMBERING_VALUE_MAX} above it, marked `unchanged`. OK on that draft only closes the
 * dialog.
 * @public
 */
export function initialNumberingValueDraft(read: ListNumberingValue): NumberingValueDraft {
  return {
    mode: 'restart',
    value: String(Math.min(read.value, NUMBERING_VALUE_MAX)),
    unchanged: true,
  };
}

/**
 * Whether OK on `draft` keeps the item as it is: the draft the dialog opened with, or a new
 * list at the item's own number typed again. Such a draft only closes the dialog. A value the
 * item cannot take back, such as 9999 for an item numbered 10002, is a change.
 * @public
 */
export function isUnchangedNumberingValueDraft(
  read: ListNumberingValue,
  draft: NumberingValueDraft
): boolean {
  if (draft.unchanged) return true;
  const typed = draft.value.trim();
  return draft.mode === 'restart' && /^\d{1,9}$/.test(typed) && Number(typed) === read.value;
}

/**
 * The draft after the user picks `mode`. Each mode starts at its natural number: the item's
 * own number for a new list, and the next number of the earlier list for a continue.
 * @public
 */
export function numberingValueDraftForMode(
  read: ListNumberingValue,
  mode: NumberingValueMode
): NumberingValueDraft {
  // A restart takes at most the largest value; a continue past it continues as it is.
  const value =
    mode === 'continue'
      ? (read.continueValue ?? read.value)
      : Math.min(read.value, NUMBERING_VALUE_MAX);
  return { mode, value: String(value) };
}

/** The commands the dialog's OK runs: a restart, or a continue that can advance. @public */
export type NumberingValueEditorCommand = Extract<
  EditorCommand,
  { type: 'restartListNumbering' | 'continueListNumbering' }
>;

/** What OK does for a typed draft, and why it cannot. @public */
export interface NumberingValueOutcome {
  /**
   * The command OK runs, or null when OK only closes: the `unchanged` draft, or a new list at
   * the number where the list already starts.
   */
  readonly command: NumberingValueEditorCommand | null;
  /** Whether OK is enabled. */
  readonly enabled: boolean;
  /** The range the typed value must be in, set while the value is not in it. */
  readonly range: { readonly min: number; readonly max: number } | null;
  /** The engine's sentence for a refused value, which `localizeDisabledReason` translates. */
  readonly refusal: string | null;
}

/**
 * What OK does for the typed draft of a "Set numbering value" dialog. `can` is the editor's
 * `can`. On an unchanged draft ({@link isUnchangedNumberingValueDraft}), OK only closes the
 * dialog: it writes no `w:num` and adds no undo step. On a fixed field
 * ({@link numberingValueFixed}), OK continues at the live next number and ignores the
 * draft's value. A new list at the number where the list already starts
 * changes nothing either.
 * @public
 */
export function numberingValueOutcome(
  read: ListNumberingValue | null,
  draft: NumberingValueDraft,
  can: (command: NumberingValueEditorCommand) => CanResult
): NumberingValueOutcome {
  if (!read) {
    return { command: null, enabled: false, range: null, refusal: LIST_RESTART_REFUSAL };
  }
  // The draft the dialog opened with, untouched: OK closes without a change, whatever the
  // live number is. The command would still split the list, for a caller that asks for it.
  // An item that cannot change keeps its reason on show.
  if (isUnchangedNumberingValueDraft(read, draft) && read.refusal === null) {
    return { command: null, enabled: true, range: null, refusal: null };
  }
  const continues = draft.mode === 'continue';
  // A list that already counts past the largest value continues at its live next number:
  // the field is fixed there (see `numberingValueFixed`), and a dialog shows that number.
  if (numberingValueFixed(read, draft.mode)) {
    return judged({ type: 'continueListNumbering' }, can);
  }
  const min = continues ? (read.continueValue ?? 0) : 0;
  const typed = draft.value.trim();
  const value = /^\d{1,4}$/.test(typed) ? Number(typed) : null;
  if (value === null || value < min || value > NUMBERING_VALUE_MAX) {
    const range = { min, max: NUMBERING_VALUE_MAX };
    return { command: null, enabled: false, range, refusal: null };
  }
  return judged(
    continues
      ? { type: 'continueListNumbering', startAt: value }
      : { type: 'restartListNumbering', startAt: value },
    can
  );
}

function judged(
  command: NumberingValueEditorCommand,
  can: (command: NumberingValueEditorCommand) => CanResult
): NumberingValueOutcome {
  const verdict = can(command);
  if (verdict.ok) return { command, enabled: true, range: null, refusal: null };
  if (verdict.reason === LIST_RESTART_NO_OP_REFUSAL) {
    return { command: null, enabled: true, range: null, refusal: null };
  }
  return { command: null, enabled: false, range: null, refusal: verdict.reason ?? null };
}

/**
 * The item's marker at the typed value, such as `V.` for 5 in upper Roman numerals
 * (ST_NumberFormat, §17.18.59), or null while the value is not a number. A restart keeps the
 * format of the item's level; a continue takes the earlier list's format. There is no
 * preview when the format is `none` or `continueFormat` is null: the editor cannot draw the
 * marker the value gives (see `ListMarkerFormat`).
 * @public
 */
export function numberingValuePreview(
  read: ListNumberingValue,
  value: string,
  mode: NumberingValueMode = 'restart'
): string | null {
  const typed = value.trim();
  if (!/^\d{1,9}$/.test(typed)) return null;
  // A value above the largest one is no value OK takes, except the item's own number, which
  // a new list keeps, and the next number of a list that counts past it, which a continue
  // takes: no preview for a marker the item will not draw.
  const number = Number(typed);
  const kept = mode === 'restart' ? read.value : read.continueValue;
  if (number > NUMBERING_VALUE_MAX && number !== kept) return null;
  // A format the editor cannot draw gives no preview rather than a wrong one.
  const format = mode === 'continue' ? read.continueFormat : read;
  if (!format) return null;
  // A level in the `none` format draws no number, so there is nothing to preview.
  const own = formatNumFmt(format.numFmt, number);
  if (own === '') return null;
  return format.markerPrefix + own + format.markerSuffix;
}

/**
 * Whether the value field is fixed in `mode`: the earlier list counts past
 * {@link NUMBERING_VALUE_MAX}, so a continue takes only its next number. A dialog then shows
 * the field read-only at the live `continueValue`, with {@link numberingValueFixedReason} as
 * its description, and OK continues at that number whatever the draft holds.
 * @public
 */
export function numberingValueFixed(
  read: ListNumberingValue | null,
  mode: NumberingValueMode
): boolean {
  return mode === 'continue' && (read?.continueValue ?? 0) > NUMBERING_VALUE_MAX;
}

/**
 * Why the value field is fixed, which `localizeDisabledReason` translates. The commands take
 * `startAt` up to {@link NUMBERING_VALUE_MAX}; past it, a continue runs without a value.
 * @public
 */
export const numberingValueFixedReason: string = `past ${MAX_RESTART_AT}, the list continues only at the next number of the earlier list`;

/**
 * A key that changes when the read changes, so a dialog can drop a refusal that no longer
 * stands. A refusal moves the editor snapshot but not the read, so the snapshot is no key.
 * @public
 */
export function numberingValueReadKey(read: ListNumberingValue | null): string {
  return read ? JSON.stringify(read) : '';
}

/**
 * Why a "Set numbering value" menu row or dialog cannot set a value, or null when it can: the
 * engine's sentence, which `localizeDisabledReason` translates.
 * @public
 */
export function numberingValueRefusal(read: ListNumberingValue | null): string | null {
  return read ? read.refusal : LIST_RESTART_REFUSAL;
}
