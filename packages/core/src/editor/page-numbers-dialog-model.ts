// The Page Numbers dialog's model, shared by the adapters: the draft the dialog seeds from the
// selection's section, and the `setPageNumbering` command its Apply sends (ECMA-376 §17.6.12).

import type { EditorCommand } from '../contracts/editor.ts';
import {
  MAX_PAGE_NUMBER_START,
  PAGE_NUMBER_FORMATS,
  type PageNumberFormat,
} from '../store/store/tree-op-section-page-numbering.ts';

/** The formats the dialog offers, in its order. @internal */
export const PAGE_NUMBER_DIALOG_FORMATS: readonly PageNumberFormat[] = PAGE_NUMBER_FORMATS;

/** The largest first page number the dialog accepts. @internal */
export const PAGE_NUMBER_DIALOG_MAX_START = MAX_PAGE_NUMBER_START;

/** The Page Numbers dialog's fields, as typed. @internal */
export interface PageNumbersDialogDraft {
  /** `other` is an authored format the dialog cannot set. It stays as it is. */
  readonly format: PageNumberFormat | 'other';
  /** `continue` numbers on from the previous section; `start` restarts at `start`. */
  readonly numbering: 'continue' | 'start';
  /** The first page number, as typed. */
  readonly start: string;
  readonly scope: 'section' | 'document';
}

/** The draft for a section's page numbering, as `snapshot().pageSetup` reports it. @internal */
export function pageNumbersDialogDraft(
  pageSetup: { readonly pageNumberFormat?: string; readonly pageNumberStart?: number } | null
): PageNumbersDialogDraft {
  const authored = pageSetup?.pageNumberFormat;
  const format =
    authored === undefined
      ? 'decimal'
      : (PAGE_NUMBER_FORMATS.find((value) => value === authored) ?? 'other');
  const start = pageSetup?.pageNumberStart;
  return {
    format,
    numbering: start === undefined ? 'continue' : 'start',
    start: String(start ?? 1),
    scope: 'section',
  };
}

/** The typed start as a page number, or null when it is not a whole number in range. @internal */
export function pageNumbersDialogStart(draft: PageNumbersDialogDraft): number | null {
  const text = draft.start.trim();
  if (!/^\d{1,4}$/.test(text)) return null;
  const value = Number(text);
  return value <= MAX_PAGE_NUMBER_START ? value : null;
}

/**
 * The command Apply sends, or null when the draft changes nothing, or `'invalid'` when the start
 * is not a page number. Only the changed fields are sent, so a format change leaves the start of
 * every written section as it is. A whole-document Apply sends both fields, except a format
 * left at `other`, which is never written. @internal
 */
export function pageNumbersDialogCommand(
  initial: PageNumbersDialogDraft,
  draft: PageNumbersDialogDraft
): Extract<EditorCommand, { type: 'setPageNumbering' }> | null | 'invalid' {
  const start = draft.numbering === 'start' ? pageNumbersDialogStart(draft) : null;
  if (draft.numbering === 'start' && start === null) return 'invalid';
  const whole = draft.scope === 'document';
  const format = draft.format === 'other' ? null : draft.format;
  const formatChanged = format !== null && (whole || draft.format !== initial.format);
  const startChanged =
    whole ||
    draft.numbering !== initial.numbering ||
    (draft.numbering === 'start' && start !== pageNumbersDialogStart(initial));
  if (!formatChanged && !startChanged) return null;
  return {
    type: 'setPageNumbering',
    ...(formatChanged && format !== null ? { format } : {}),
    ...(startChanged ? { start } : {}),
    scope: draft.scope,
  };
}
