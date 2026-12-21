// The Page Numbers dialog as a context-fed part (`DocxEditor.PageNumbersDialog`). The Vue twin
// of the React dialog: the page number format and the first page number of the selection's
// section, or of every section (`w:pgNumType`, ECMA-376 §17.6.12), sent as one
// `setPageNumbering` command with the changed fields.

import type { DocxEditorChildren } from '../docx-editor-children';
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
import {
  Fragment,
  computed,
  defineComponent,
  h,
  ref,
  type CSSProperties,
  type PropType,
} from 'vue';
import { useStableDocxId } from '../lib/stable-id';
import {
  createDialogComposition,
  NativeDialog,
  useDialogGeneration,
  type DialogCustomizationProps,
  type UseDialogReturn,
} from './dialog-parts';
import { useTranslation, type TranslationKey } from '../i18n';
import { useDocxEditor } from './context';

/** The Page Numbers dialog's draft. @public */
export type PageNumbersDialogFields = PageNumbersDialogDraft;

/** Page Numbers dialog draft and actions. `apply` sends `setPageNumbering`. @public */
export interface UsePageNumbersDialogReturn extends UseDialogReturn<PageNumbersDialogFields> {}

/** Props for `DocxEditor.PageNumbersDialog`. @public */
export interface DocxEditorPageNumbersDialogProps extends DialogCustomizationProps {
  /** Whether the dialog is shown. The host owns this state. */
  open: boolean;
  /** Called on Cancel, Escape, overlay click, and after a successful Apply. */
  onClose: () => void;
}

const composition = createDialogComposition<
  PageNumbersDialogFields,
  'format' | 'numbering' | 'scope'
>('PageNumbersDialog');

/** Read the enclosing Page Numbers dialog draft. @public */
export function usePageNumbersDialog(): UsePageNumbersDialogReturn {
  return composition.useContext() as UsePageNumbersDialogReturn;
}

const FORMAT_LABELS: Record<PageNumbersDialogDraft['format'], TranslationKey> = {
  decimal: 'dialogs.pageNumbers.formatDecimal',
  lowerRoman: 'dialogs.pageNumbers.formatLowerRoman',
  upperRoman: 'dialogs.pageNumbers.formatUpperRoman',
  lowerLetter: 'dialogs.pageNumbers.formatLowerLetter',
  upperLetter: 'dialogs.pageNumbers.formatUpperLetter',
  other: 'dialogs.pageNumbers.formatOther',
};

const dialogProps = {
  children: Object as PropType<DocxEditorChildren>,
  open: { type: Boolean, required: true },
  onClose: { type: Function as PropType<() => void>, required: true },
  className: { type: String, default: undefined },
  style: Object as PropType<CSSProperties>,
  preset: { type: Boolean, default: true },
} as const;

const OpenPageNumbersDialog = defineComponent({
  name: 'DocxEditorOpenPageNumbersDialog',
  props: dialogProps,
  setup(props, { slots }) {
    const { t } = useTranslation();
    const editor = useDocxEditor();
    const currentGeneration = useDialogGeneration(() => props.open, props.onClose);
    // Read once per opening: the dialog is modal, so the section under the caret stays put.
    const initial = pageNumbersDialogDraft(editor.value?.snapshot().pageSetup ?? null);
    const draft = ref<PageNumbersDialogDraft>({ ...initial });
    const refusal = ref<string | null>(null);
    const id = useStableDocxId('page-numbers');
    const messageId = `${id}-message`;

    const command = computed(() => pageNumbersDialogCommand(initial, draft.value));
    const invalid = computed(() => command.value === 'invalid');
    const message = computed(
      () =>
        refusal.value ??
        (invalid.value
          ? t('dialogs.pageNumbers.range', { max: PAGE_NUMBER_DIALOG_MAX_START })
          : null)
    );

    const handleApply = () => {
      const value = editor.value;
      const chosen = command.value;
      if (!value || chosen === 'invalid') return;
      if (!currentGeneration() || chosen === null) {
        props.onClose();
        return;
      }
      const result = value.exec(chosen);
      if (result.ok) props.onClose();
      else refusal.value = localizeDisabledReason(result.reason ?? null, t);
    };

    const setValue: UsePageNumbersDialogReturn['setValue'] = (field, value) => {
      draft.value = { ...draft.value, [field]: value };
      refusal.value = null;
    };
    const context: UsePageNumbersDialogReturn = {
      values: computed(() => draft.value),
      errors: computed(() => (message.value ? { form: message.value } : {})),
      isEnabled: computed(() => !invalid.value),
      setValue,
      apply: handleApply,
      cancel: () => props.onClose(),
    };
    const renderParts = composition.provideContext(context);

    return () => {
      if (!props.open) return null;
      const current = draft.value;
      const defaults = (
        <Fragment>
          <div data-docx-part="header" class="docx-dialog__header">
            <span data-docx-part="title" class="docx-dialog__title">
              {t('dialogs.pageNumbers.title')}
            </span>
          </div>
          <div data-docx-part="body" class="docx-dialog__body">
            <div data-docx-part="field" data-docx-field="format" class="docx-dialog__row">
              <label class="docx-dialog__label" for={`${id}-format`}>
                {t('dialogs.pageNumbers.format')}
              </label>
              <select
                id={`${id}-format`}
                class="docx-dialog__select"
                value={current.format}
                onChange={(event: Event) =>
                  setValue(
                    'format',
                    (event.target as HTMLSelectElement).value as PageNumbersDialogDraft['format']
                  )
                }
              >
                {PAGE_NUMBER_DIALOG_FORMATS.map((format) => (
                  <option key={format} value={format} selected={current.format === format}>
                    {t(FORMAT_LABELS[format])}
                  </option>
                ))}
                {initial.format === 'other' ? (
                  <option value="other" selected={current.format === 'other'}>
                    {t(FORMAT_LABELS.other)}
                  </option>
                ) : null}
              </select>
            </div>
            <fieldset
              data-docx-part="field"
              data-docx-field="numbering"
              class="docx-dialog__fieldset"
            >
              <legend class="docx-dialog__label">{t('dialogs.pageNumbers.numbering')}</legend>
              <label class="docx-dialog__checkbox-row">
                <input
                  type="radio"
                  name={`${id}-numbering`}
                  checked={current.numbering === 'continue'}
                  onChange={() => setValue('numbering', 'continue')}
                />
                {t('dialogs.pageNumbers.continue')}
              </label>
              <div class="docx-dialog__checkbox-row docx-dialog__checkbox-row--field">
                <label class="docx-dialog__checkbox-choice">
                  <input
                    type="radio"
                    name={`${id}-numbering`}
                    checked={current.numbering === 'start'}
                    onChange={() => setValue('numbering', 'start')}
                  />
                  {t('dialogs.pageNumbers.startAt')}
                </label>
                <input
                  type="number"
                  inputmode="numeric"
                  class="docx-dialog__input"
                  aria-label={t('dialogs.pageNumbers.startAt')}
                  min={0}
                  max={PAGE_NUMBER_DIALOG_MAX_START}
                  step={1}
                  value={current.start}
                  disabled={current.numbering !== 'start'}
                  aria-invalid={invalid.value ? true : undefined}
                  aria-describedby={messageId}
                  onInput={(event: Event) =>
                    setValue('start', (event.target as HTMLInputElement).value)
                  }
                />
              </div>
            </fieldset>
            <div data-docx-part="field" data-docx-field="scope" class="docx-dialog__row">
              <label class="docx-dialog__label" for={`${id}-scope`}>
                {t('dialogs.pageNumbers.scope')}
              </label>
              <select
                id={`${id}-scope`}
                class="docx-dialog__select"
                value={current.scope}
                onChange={(event: Event) =>
                  setValue(
                    'scope',
                    (event.target as HTMLSelectElement).value as PageNumbersDialogDraft['scope']
                  )
                }
              >
                <option value="section" selected={current.scope === 'section'}>
                  {t('dialogs.pageNumbers.scopeSection')}
                </option>
                <option value="document" selected={current.scope === 'document'}>
                  {t('dialogs.pageNumbers.scopeDocument')}
                </option>
              </select>
            </div>
            <div class="docx-dialog__row">
              <span id={messageId} data-docx-part="error" role="status" class="docx-dialog__error">
                {message.value}
              </span>
            </div>
          </div>
          <div data-docx-part="footer" class="docx-dialog__footer">
            <button
              data-docx-part="apply"
              class="docx-dialog__button docx-dialog__apply"
              type="button"
              disabled={invalid.value}
              onClick={handleApply}
            >
              {t('common.apply')}
            </button>
            <button
              data-docx-part="cancel"
              class="docx-dialog__button docx-dialog__cancel"
              type="button"
              onClick={props.onClose}
            >
              {t('common.cancel')}
            </button>
          </div>
        </Fragment>
      );
      return (
        <NativeDialog
          kind="pageNumbers"
          label={t('dialogs.pageNumbers.title')}
          onClose={props.onClose}
          class={props.className}
          style={props.style}
          onKeydown={(event: KeyboardEvent) => {
            if (
              event.key === 'Enter' &&
              !isComposingKeyEvent(event) &&
              // Safari ends a composition with a keydown that reads 229, not Enter's code.
              event.keyCode !== 229 &&
              isHTMLElementNode(event.target) &&
              event.target.localName === 'input' &&
              (event.target as HTMLInputElement).type === 'number'
            ) {
              event.preventDefault();
              handleApply();
            }
          }}
          content={() =>
            renderParts(
              defaults,
              slots.default?.() ?? (props.children ? [props.children] : []),
              props.preset
            )
          }
        />
      );
    };
  },
});

/** The dialog is mounted only while it is open, so each opening starts a fresh draft. */
const PageNumbersDialogImpl = defineComponent({
  name: 'DocxEditorPageNumbersDialog',
  props: dialogProps,
  setup(props, { slots }) {
    return () => (props.open ? h(OpenPageNumbersDialog, { ...props }, slots) : null);
  },
});

/** The Page Numbers dialog with replaceable controls and layout. @public */
export const DocxEditorPageNumbersDialog = Object.assign(PageNumbersDialogImpl, {
  ...composition.parts,
});
