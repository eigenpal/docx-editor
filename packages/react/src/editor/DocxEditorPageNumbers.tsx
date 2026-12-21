import {
  createDialogParts,
  useDialogDocument,
  DialogFrame,
  type DialogCustomizationProps,
  type UseDialogReturn,
} from './dialog-parts';
// The Page Numbers dialog as a context-fed part (`DocxEditor.PageNumbersDialog`).
//
// The page number format and the first page number of the selection's section, or of every
// section: `w:pgNumType` (ECMA-376 §17.6.12). The form seeds from `snapshot().pageSetup` when the
// dialog opens, and Apply sends one `setPageNumbering` command with the changed fields, so the
// dialog is one undo step. An Apply that changes nothing writes nothing.

import { useCallback, useId, useState } from 'react';
import type { ReactElement } from 'react';
import {
  isComposingKeyEvent,
  isHTMLElementNode,
  PAGE_NUMBER_DIALOG_FORMATS,
  PAGE_NUMBER_DIALOG_MAX_START,
  pageNumbersDialogCommand,
  pageNumbersDialogDraft,
  type PageNumbersDialogDraft,
} from '@docx-editor.dev/core/editor';
import { localizeDisabledReason } from '@docx-editor.dev/i18n';
import { useTranslation, type TranslationKey } from '../i18n';
import { useDocxEditor } from './context';

/** Props for `DocxEditor.PageNumbersDialog`. @public */
export interface DocxEditorPageNumbersDialogProps extends DialogCustomizationProps {
  /** Whether the dialog is shown. The host owns this state. */
  open: boolean;
  /** Called on Cancel, Escape, overlay click, and after a successful Apply. */
  onClose: () => void;
}

/** The Page Numbers dialog's draft. @public */
export type PageNumbersDialogFields = PageNumbersDialogDraft;

/** Page Numbers dialog draft and actions. `apply` sends `setPageNumbering`. @public */
export interface UsePageNumbersDialogReturn extends UseDialogReturn<PageNumbersDialogFields> {}

const FORMAT_LABELS: Record<PageNumbersDialogDraft['format'], TranslationKey> = {
  decimal: 'dialogs.pageNumbers.formatDecimal',
  lowerRoman: 'dialogs.pageNumbers.formatLowerRoman',
  upperRoman: 'dialogs.pageNumbers.formatUpperRoman',
  lowerLetter: 'dialogs.pageNumbers.formatLowerLetter',
  upperLetter: 'dialogs.pageNumbers.formatUpperLetter',
  other: 'dialogs.pageNumbers.formatOther',
};

function PageNumbersDialogRoot(props: DocxEditorPageNumbersDialogProps): ReactElement | null {
  return props.open ? <OpenPageNumbersDialog {...props} /> : null;
}

function OpenPageNumbersDialog({
  open,
  onClose,
  className,
  style,
  children,
  preset = true,
}: DocxEditorPageNumbersDialogProps): ReactElement | null {
  const { t } = useTranslation();
  const editor = useDocxEditor();
  const validDocument = useDialogDocument(open, onClose);
  // Read once per opening: the dialog is modal, so the section under the caret stays put.
  const [initial] = useState(() => pageNumbersDialogDraft(editor?.snapshot().pageSetup ?? null));
  const [draft, setDraft] = useState(initial);
  const [refusal, setRefusal] = useState<string | null>(null);
  const id = useId();
  const messageId = `${id}-message`;

  const command = pageNumbersDialogCommand(initial, draft);
  const invalid = command === 'invalid';
  const message =
    refusal ??
    (invalid ? t('dialogs.pageNumbers.range', { max: PAGE_NUMBER_DIALOG_MAX_START }) : null);

  const handleApply = useCallback(() => {
    if (!editor || invalid) return;
    if (!validDocument()) {
      onClose();
      return;
    }
    if (command === null) {
      onClose();
      return;
    }
    const result = editor.exec(command as Exclude<typeof command, 'invalid'>);
    if (result.ok) onClose();
    else setRefusal(localizeDisabledReason(result.reason ?? null, t));
  }, [editor, invalid, validDocument, onClose, command, t]);

  const setValue = <K extends keyof PageNumbersDialogDraft>(
    field: K,
    value: PageNumbersDialogDraft[K]
  ): void => {
    setDraft((previous) => ({ ...previous, [field]: value }));
    setRefusal(null);
  };

  const state: UsePageNumbersDialogReturn = {
    values: draft,
    setValue,
    errors: message ? { form: message } : {},
    isEnabled: !invalid,
    apply: handleApply,
    cancel: onClose,
  };

  return (
    <DialogFrame
      kind="pageNumbers"
      className={className}
      style={style}
      label={t('dialogs.pageNumbers.title')}
      onClose={onClose}
      onKeyDown={(event) => {
        if (
          event.key === 'Enter' &&
          !isComposingKeyEvent(event.nativeEvent) &&
          event.keyCode !== 229 &&
          isHTMLElementNode(event.target) &&
          event.target.localName === 'input' &&
          (event.target as HTMLInputElement).type === 'number'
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
                {t('dialogs.pageNumbers.title')}
              </span>
            </div>
            <div data-docx-part="body" className="docx-dialog__body">
              <div data-docx-part="field" data-docx-field="format" className="docx-dialog__row">
                <label className="docx-dialog__label" htmlFor={`${id}-format`}>
                  {t('dialogs.pageNumbers.format')}
                </label>
                <select
                  id={`${id}-format`}
                  className="docx-dialog__select"
                  value={draft.format}
                  onChange={(event) =>
                    setValue('format', event.target.value as PageNumbersDialogDraft['format'])
                  }
                >
                  {PAGE_NUMBER_DIALOG_FORMATS.map((format) => (
                    <option key={format} value={format}>
                      {t(FORMAT_LABELS[format])}
                    </option>
                  ))}
                  {initial.format === 'other' ? (
                    <option value="other">{t(FORMAT_LABELS.other)}</option>
                  ) : null}
                </select>
              </div>
              <fieldset
                data-docx-part="field"
                data-docx-field="numbering"
                className="docx-dialog__fieldset"
              >
                <legend className="docx-dialog__label">{t('dialogs.pageNumbers.numbering')}</legend>
                <label className="docx-dialog__checkbox-row">
                  <input
                    type="radio"
                    name={`${id}-numbering`}
                    checked={draft.numbering === 'continue'}
                    onChange={() => setValue('numbering', 'continue')}
                  />
                  {t('dialogs.pageNumbers.continue')}
                </label>
                <div className="docx-dialog__checkbox-row docx-dialog__checkbox-row--field">
                  <label className="docx-dialog__checkbox-choice">
                    <input
                      type="radio"
                      name={`${id}-numbering`}
                      checked={draft.numbering === 'start'}
                      onChange={() => setValue('numbering', 'start')}
                    />
                    {t('dialogs.pageNumbers.startAt')}
                  </label>
                  <input
                    type="number"
                    inputMode="numeric"
                    className="docx-dialog__input"
                    aria-label={t('dialogs.pageNumbers.startAt')}
                    min={0}
                    max={PAGE_NUMBER_DIALOG_MAX_START}
                    step={1}
                    value={draft.start}
                    disabled={draft.numbering !== 'start'}
                    aria-invalid={invalid ? true : undefined}
                    aria-describedby={messageId}
                    onChange={(event) => setValue('start', event.target.value)}
                  />
                </div>
              </fieldset>
              <div data-docx-part="field" data-docx-field="scope" className="docx-dialog__row">
                <label className="docx-dialog__label" htmlFor={`${id}-scope`}>
                  {t('dialogs.pageNumbers.scope')}
                </label>
                <select
                  id={`${id}-scope`}
                  className="docx-dialog__select"
                  value={draft.scope}
                  onChange={(event) =>
                    setValue('scope', event.target.value as PageNumbersDialogDraft['scope'])
                  }
                >
                  <option value="section">{t('dialogs.pageNumbers.scopeSection')}</option>
                  <option value="document">{t('dialogs.pageNumbers.scopeDocument')}</option>
                </select>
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
                disabled={invalid}
                onClick={handleApply}
              >
                {t('common.apply')}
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

const parts = createDialogParts<'format' | 'numbering' | 'scope', UsePageNumbersDialogReturn>();

/** Read the enclosing Page Numbers dialog draft. @public */
export function usePageNumbersDialog(): UsePageNumbersDialogReturn {
  return parts.useState();
}

/** The Page Numbers dialog with replaceable controls and layout. @public */
export const DocxEditorPageNumbersDialog = Object.assign(PageNumbersDialogRoot, {
  Header: parts.Header,
  Title: parts.Title,
  Body: parts.Body,
  Footer: parts.Footer,
  /** Apply: write the format and the start to the section, or to every section. */
  Apply: parts.Apply,
  Cancel: parts.Cancel,
  Error: parts.Error,
  Field: parts.Field,
});
