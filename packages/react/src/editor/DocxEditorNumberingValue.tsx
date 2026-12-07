import {
  createDialogParts,
  useDialogDocument,
  DialogFrame,
  type DialogCustomizationProps,
  type UseDialogReturn,
} from './dialog-parts';
// The Set numbering value dialog as a context-fed part (`DocxEditor.NumberingValueDialog`).
//
// The dialog sets the number of the numbered list item at the caret. "Start new list" runs
// `restartListNumbering`: a new `w:num` with a `w:startOverride` (ECMA-376 §17.9.8, §17.9.26).
// "Continue from previous list" runs `continueListNumbering`: the item joins the earlier list
// (`w:numId`, §17.9.18), and a value above its next number skips the numbers between. Every
// change asks the engine whether the command would run, so the dialog shows its reason.

import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import {
  isComposingKeyEvent,
  initialNumberingValueDraft,
  isUnchangedNumberingValueDraft,
  isHTMLElementNode,
  numberingValueDraftForMode,
  numberingValueFixed,
  numberingValueFixedReason,
  numberingValuePreview,
  numberingValueReadKey,
  numberingValueOutcome,
  NUMBERING_VALUE_MAX,
  type NumberingValueMode,
} from '@docx-editor.dev/core/editor';
import type { EditorSnapshot, ListNumberingValue } from '@docx-editor.dev/core/contracts/editor';
import { localizeDisabledReason } from '@docx-editor.dev/i18n';
import { useTranslation, type TranslationKey } from '../i18n';
import { useDocxEditor } from './context';
import { useEditorState } from './useEditorState';

/** Props for `DocxEditor.NumberingValueDialog`. @public */
export interface DocxEditorNumberingValueDialogProps extends DialogCustomizationProps {
  /** Whether the dialog is shown. The host owns this state. */
  open: boolean;
  /** Called on Cancel, Escape, overlay click, and after a successful OK. */
  onClose: () => void;
}

/** The Set numbering value dialog's draft, as typed. @public */
export interface NumberingValueDialogFields {
  /** `restart` starts a new list; `continue` continues the list before the item's list. */
  mode: NumberingValueMode;
  /** The number of the item, as typed. */
  value: string;
}

/** Set numbering value dialog draft and actions. `apply` is OK. @public */
export interface UseNumberingValueDialogReturn extends UseDialogReturn<NumberingValueDialogFields> {
  /** The numbering of the item at the caret, or null when the caret is not in one. */
  readonly numbering: ListNumberingValue | null;
  /**
   * The typed value as the item draws it after OK, or null while it is not a number or the
   * editor cannot draw the marker (see `numberingValuePreview`).
   */
  readonly preview: string | null;
  /**
   * Whether OK keeps the item as it is and only closes: the draft the dialog opened with, or
   * the item's own number typed again (see `isUnchangedNumberingValueDraft`). Every
   * `setValue` call ends the opening draft.
   */
  readonly unchanged: boolean;
  /**
   * Whether the value field is fixed: the earlier list counts past 9999, so a continue takes
   * only its next number, which `values.value` shows. A custom part shows its field read-only
   * then, with `numberingValueFixedReason` (see `numberingValueFixed`).
   */
  readonly fixed: boolean;
}

function NumberingValueDialogRoot(props: DocxEditorNumberingValueDialogProps): ReactElement | null {
  return props.open ? <OpenNumberingValueDialog {...props} /> : null;
}

const selectRevision = (snapshot: EditorSnapshot): unknown => snapshot;

function OpenNumberingValueDialog({
  open,
  onClose,
  className,
  style,
  children,
  preset = true,
}: DocxEditorNumberingValueDialogProps): ReactElement | null {
  const { t } = useTranslation();
  const editor = useDocxEditor();
  const validDocument = useDialogDocument(open, onClose);
  // Asked again on every editor change: a peer's edit can move the item or the earlier list.
  // Typing in the dialog changes nothing in the editor, so it reads the cached answer.
  const revision = useEditorState(selectRevision);
  const live = useMemo(
    () => editor?.query({ type: 'listNumberingValue' }) ?? null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the revision is the cache key
    [editor, revision]
  );
  const [opened] = useState(live);
  // A peer's edit that takes the caret off the item closes the dialog: OK must not set the
  // number of another item.
  const moved = opened !== null && live?.paragraphId !== opened.paragraphId;
  const numbering = moved ? null : live;
  useEffect(() => {
    if (moved) onClose();
  }, [moved, onClose]);
  const [initial] = useState(() =>
    opened ? initialNumberingValueDraft(opened) : { mode: 'restart' as const, value: '' }
  );
  const [typedMode, setMode] = useState<NumberingValueMode>(initial.mode);
  const [typedValue, setValueText] = useState(initial.value);
  // Until the user changes the draft, it follows the live number and OK only closes.
  const [unchanged, setUnchanged] = useState(true);
  const draft =
    unchanged && numbering
      ? initialNumberingValueDraft(numbering)
      : { mode: typedMode, value: typedValue };
  const { mode } = draft;
  // A fixed field shows the live next number, which OK continues at.
  const value = numberingValueFixed(numbering, mode)
    ? String(numbering!.continueValue)
    : draft.value;
  const [refusal, setRefusal] = useState<string | null>(null);
  const valueId = useId();
  const messageId = useId();
  const continueHintId = useId();
  const fixedHintId = useId();
  const groupName = useId();

  const outcome = useMemo(
    () =>
      numberingValueOutcome(numbering, { mode, value, unchanged }, (command) =>
        editor ? editor.can(command) : { ok: false, code: 'unsupported', reason: '' }
      ),
    [numbering, mode, value, unchanged, editor]
  );
  const reason = outcome.range
    ? t('dialogs.numberingValue.range', outcome.range)
    : localizeDisabledReason(outcome.refusal, t);
  const message = refusal ?? reason;
  const fixed = numberingValueFixed(numbering, mode);
  const continueReason = numbering?.continueRefusal
    ? localizeDisabledReason(numbering.continueRefusal, t)
    : null;
  const keeps = numbering
    ? isUnchangedNumberingValueDraft(numbering, { mode, value, unchanged })
    : unchanged;
  // An unchanged draft keeps the item's own number, also one above the largest value.
  const preview = numbering
    ? numberingValuePreview(numbering, unchanged ? String(numbering.value) : value, mode)
    : null;
  // A change to the item's numbering can enable OK again, so a refusal from an earlier OK no
  // longer stands. The refusal itself moves the snapshot, so the key is the read, not the
  // snapshot.
  const liveKey = numberingValueReadKey(live);
  useEffect(() => {
    setRefusal(null);
  }, [liveKey]);

  const handleApply = useCallback(() => {
    if (!outcome.enabled || !editor) return;
    if (!validDocument() || !outcome.command) {
      onClose();
      return;
    }
    const result = editor.exec(outcome.command);
    if (result.ok) onClose();
    // A write that gives no reason still says that it failed.
    else
      setRefusal(
        localizeDisabledReason(result.reason ?? null, t) ?? t('dialogs.numberingValue.failed')
      );
  }, [outcome.enabled, outcome.command, editor, validDocument, onClose, t]);

  const state: UseNumberingValueDialogReturn = {
    values: { mode, value },
    setValue(field, next) {
      if (field === 'mode') {
        const picked = numbering
          ? numberingValueDraftForMode(numbering, next as NumberingValueMode)
          : { mode: next as NumberingValueMode, value };
        setMode(picked.mode);
        setValueText(picked.value);
      } else {
        setMode(mode);
        setValueText(next as string);
      }
      setUnchanged(false);
      setRefusal(null);
    },
    errors: message ? { form: message } : {},
    isEnabled: outcome.enabled,
    apply: handleApply,
    cancel: onClose,
    numbering,
    preview,
    unchanged: keeps,
    fixed,
  };
  const modeOption = (option: NumberingValueMode, labelKey: TranslationKey, disabled: boolean) => (
    <label className="docx-dialog__checkbox-row">
      <input
        type="radio"
        name={groupName}
        value={option}
        checked={mode === option}
        disabled={disabled}
        {...(option === 'continue' && continueReason ? { 'aria-describedby': continueHintId } : {})}
        onChange={() => state.setValue('mode', option)}
      />
      {t(labelKey)}
    </label>
  );
  return (
    <DialogFrame
      kind="numberingValue"
      className={className}
      style={style}
      label={t('dialogs.numberingValue.title')}
      onClose={onClose}
      onKeyDown={(event) => {
        if (
          event.key === 'Enter' &&
          !isComposingKeyEvent(event.nativeEvent) &&
          event.keyCode !== 229 &&
          isHTMLElementNode(event.target) &&
          event.target.localName === 'input'
        ) {
          event.preventDefault();
          handleApply();
        }
      }}
    >
      <parts.Composition
        state={state}
        preset={preset}
        defaults={
          <>
            <div data-docx-part="header" className="docx-dialog__header">
              <span data-docx-part="title" className="docx-dialog__title">
                {t('dialogs.numberingValue.title')}
              </span>
            </div>
            <div data-docx-part="body" className="docx-dialog__body">
              <fieldset
                data-docx-part="field"
                data-docx-field="mode"
                className="docx-dialog__fieldset"
                aria-label={t('dialogs.numberingValue.mode')}
                disabled={!numbering}
              >
                {modeOption('restart', 'dialogs.numberingValue.startNewList', false)}
                {modeOption(
                  'continue',
                  'dialogs.numberingValue.continueList',
                  numbering?.continueValue == null
                )}
                {continueReason ? (
                  <p
                    id={continueHintId}
                    data-docx-part="hint"
                    // Shown on hover or keyboard focus in the group; screen readers read it
                    // through the option's aria-describedby at any time.
                    className="docx-dialog__hint docx-dialog__hint--on-focus"
                  >
                    {continueReason}
                  </p>
                ) : null}
              </fieldset>
              <div data-docx-part="field" data-docx-field="value" className="docx-dialog__row">
                <label className="docx-dialog__label" htmlFor={valueId}>
                  {t('dialogs.numberingValue.value')}
                </label>
                <input
                  id={valueId}
                  type="number"
                  inputMode="numeric"
                  className="docx-dialog__input"
                  min={mode === 'continue' ? (numbering?.continueValue ?? 0) : 0}
                  max={Math.max(NUMBERING_VALUE_MAX, numbering?.continueValue ?? 0)}
                  // A list that counts past the largest value continues at its next number only.
                  readOnly={fixed}
                  step={1}
                  value={value}
                  disabled={!numbering}
                  aria-invalid={outcome.range ? true : undefined}
                  // The value is what the dialog asks for, so it takes the focus.
                  data-docx-autofocus=""
                  aria-describedby={fixed ? `${fixedHintId} ${messageId}` : messageId}
                  onChange={(event) => state.setValue('value', event.target.value)}
                />
              </div>
              {fixed ? (
                <p id={fixedHintId} data-docx-part="hint" className="docx-dialog__hint">
                  {localizeDisabledReason(numberingValueFixedReason, t)}
                </p>
              ) : null}
              <div data-docx-part="preview" className="docx-dialog__row" aria-live="polite">
                {preview === null ? null : t('dialogs.numberingValue.preview', { value: preview })}
              </div>
              <div className="docx-dialog__row">
                <span
                  id={messageId}
                  data-docx-part="error"
                  role="status"
                  className="docx-dialog__error"
                >
                  {message}
                </span>
              </div>
            </div>
            <div data-docx-part="footer" className="docx-dialog__footer">
              <button
                type="button"
                className="docx-dialog__button docx-dialog__apply"
                data-docx-part="apply"
                disabled={!outcome.enabled}
                onClick={handleApply}
              >
                {t('dialogs.numberingValue.submit')}
              </button>
              <button
                type="button"
                className="docx-dialog__button docx-dialog__cancel"
                data-docx-part="cancel"
                onClick={onClose}
              >
                {t('common.cancel')}
              </button>
            </div>
          </>
        }
      >
        {children}
      </parts.Composition>
    </DialogFrame>
  );
}

const parts = createDialogParts<'mode' | 'value', UseNumberingValueDialogReturn>();

/** Read the enclosing Set numbering value dialog draft. @public */
export function useNumberingValueDialog(): UseNumberingValueDialogReturn {
  return parts.useState();
}

/** The Set numbering value dialog with replaceable controls and layout. @public */
export const DocxEditorNumberingValueDialog = Object.assign(NumberingValueDialogRoot, {
  Header: parts.Header,
  Title: parts.Title,
  Body: parts.Body,
  Footer: parts.Footer,
  /** OK: set the typed number at the caret's list item. */
  Apply: parts.Apply,
  Cancel: parts.Cancel,
  Error: parts.Error,
  Field: parts.Field,
  /** The typed value in the format of the item's level. */
  Preview: parts.part('preview'),
});
