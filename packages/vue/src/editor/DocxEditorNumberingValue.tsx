// The Set numbering value dialog as a context-fed part (`DocxEditor.NumberingValueDialog`). The
// Vue twin of the React dialog: "Start new list" runs `restartListNumbering` (a new `w:num`
// with a `w:startOverride`, ECMA-376 §17.9.8, §17.9.26), and "Continue from previous list"
// runs `continueListNumbering` (the earlier list's `w:numId`, §17.9.18). Every change asks the
// engine whether the command would run, so both adapters answer alike.

import type { DocxEditorChildren } from '../docx-editor-children';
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
import type { ListNumberingValue } from '@docx-editor.dev/core/contracts/editor';
import { localizeDisabledReason } from '@docx-editor.dev/i18n';
import {
  Fragment,
  computed,
  defineComponent,
  h,
  ref,
  watch,
  type ComputedRef,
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
import { useEditorState } from './useEditorState';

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
  readonly numbering: ComputedRef<ListNumberingValue | null>;
  /**
   * The typed value as the item draws it after OK, or null while it is not a number or the
   * editor cannot draw the marker (see `numberingValuePreview`).
   */
  readonly preview: ComputedRef<string | null>;
  /**
   * Whether OK keeps the item as it is and only closes: the draft the dialog opened with, or
   * the item's own number typed again (see `isUnchangedNumberingValueDraft`). Every
   * `setValue` call ends the opening draft.
   */
  readonly unchanged: ComputedRef<boolean>;
  /**
   * Whether the value field is fixed: the earlier list counts past 9999, so a continue takes
   * only its next number, which `values.value` shows. A custom part shows its field read-only
   * then, with `numberingValueFixedReason` (see `numberingValueFixed`).
   */
  readonly fixed: ComputedRef<boolean>;
}

/** Props for `DocxEditor.NumberingValueDialog`. @public */
export interface DocxEditorNumberingValueDialogProps extends DialogCustomizationProps {
  /** Whether the dialog is shown. The host owns this state. */
  open: boolean;
  /** Called on Cancel, Escape, overlay click, and after a successful OK. */
  onClose: () => void;
}

const composition = createDialogComposition<NumberingValueDialogFields, 'mode' | 'value'>(
  'NumberingValueDialog'
);

/** Read the enclosing Set numbering value dialog draft. @public */
export function useNumberingValueDialog(): UseNumberingValueDialogReturn {
  return composition.useContext() as UseNumberingValueDialogReturn;
}

const dialogProps = {
  children: Object as PropType<DocxEditorChildren>,
  open: { type: Boolean, required: true },
  onClose: { type: Function as PropType<() => void>, required: true },
  className: { type: String, default: undefined },
  style: Object as PropType<CSSProperties>,
  preset: { type: Boolean, default: true },
} as const;

const OpenNumberingValueDialog = defineComponent({
  name: 'DocxEditorOpenNumberingValueDialog',
  props: dialogProps,
  setup(props, { slots }) {
    const { t } = useTranslation();
    const editor = useDocxEditor();
    const currentGeneration = useDialogGeneration(() => props.open, props.onClose);
    // Asked again on every editor change: a peer's edit can move the item or the earlier list.
    const snapshot = useEditorState((state) => state);
    const live = computed(() => {
      void snapshot.value;
      return editor.value?.query({ type: 'listNumberingValue' }) ?? null;
    });
    // Keep the opening w:numPr (CT_NumPr, ECMA-376 Part 1 §17.3.1.19)
    // from the same read as the first preview.
    const opened = live.value;
    // A peer's edit that takes the caret off the item closes the dialog: OK must not set the
    // number of another item.
    const moved = computed(() => opened !== null && live.value?.paragraphId !== opened.paragraphId);
    watch(moved, (value) => {
      if (value) props.onClose();
    });
    const numbering = computed(() => (moved.value ? null : live.value));
    const initial = opened
      ? initialNumberingValueDraft(opened)
      : { mode: 'restart' as const, value: '' };
    const typedMode = ref<NumberingValueMode>(initial.mode);
    const typedValue = ref(initial.value);
    // Until the user changes the draft, it follows the live number and OK only closes.
    const unchanged = ref(true);
    const draft = computed(() =>
      unchanged.value && numbering.value
        ? initialNumberingValueDraft(numbering.value)
        : { mode: typedMode.value, value: typedValue.value }
    );
    const mode = computed(() => draft.value.mode);
    // A fixed field shows the live next number, which OK continues at.
    const value = computed(() =>
      numberingValueFixed(numbering.value, mode.value)
        ? String(numbering.value!.continueValue)
        : draft.value.value
    );
    const refusal = ref<string | null>(null);
    const valueId = useStableDocxId('numbering-value');
    const messageId = useStableDocxId('numbering-message');
    const continueHintId = useStableDocxId('numbering-continue-hint');
    const fixedHintId = useStableDocxId('numbering-fixed-hint');
    const groupName = useStableDocxId('numbering-mode');

    const outcome = computed(() =>
      numberingValueOutcome(
        numbering.value,
        { mode: mode.value, value: value.value, unchanged: unchanged.value },
        (command) =>
          editor.value ? editor.value.can(command) : { ok: false, code: 'unsupported', reason: '' }
      )
    );
    const canApply = computed(() => outcome.value.enabled);
    const fixed = computed(() => numberingValueFixed(numbering.value, mode.value));
    const message = computed(() => {
      if (refusal.value) return refusal.value;
      const range = outcome.value.range;
      if (range) return t('dialogs.numberingValue.range', range);
      return localizeDisabledReason(outcome.value.refusal, t);
    });
    const continueReason = computed(() =>
      numbering.value?.continueRefusal
        ? localizeDisabledReason(numbering.value.continueRefusal, t)
        : null
    );
    const keeps = computed(() =>
      numbering.value
        ? isUnchangedNumberingValueDraft(numbering.value, {
            mode: mode.value,
            value: value.value,
            unchanged: unchanged.value,
          })
        : unchanged.value
    );
    // An unchanged draft keeps the item's own number, also one above the largest value.
    const preview = computed(() =>
      numbering.value
        ? numberingValuePreview(
            numbering.value,
            unchanged.value ? String(numbering.value.value) : value.value,
            mode.value
          )
        : null
    );
    // A change to the item's numbering can enable OK again, so a refusal from an earlier OK no
    // longer stands. The refusal itself moves the snapshot, so the key is the read, not the
    // snapshot.
    watch(
      () => numberingValueReadKey(live.value),
      () => {
        refusal.value = null;
      }
    );

    const handleApply = () => {
      const current = editor.value;
      if (!canApply.value || !current) return;
      const command = outcome.value.command;
      if (!currentGeneration() || !command) {
        props.onClose();
        return;
      }
      const result = current.exec(command);
      if (result.ok) props.onClose();
      // A write that gives no reason still says that it failed.
      else
        refusal.value =
          localizeDisabledReason(result.reason ?? null, t) ?? t('dialogs.numberingValue.failed');
    };

    const setValue: UseNumberingValueDialogReturn['setValue'] = (field, next) => {
      if (field === 'mode') {
        const picked = numbering.value
          ? numberingValueDraftForMode(numbering.value, next as NumberingValueMode)
          : { mode: next as NumberingValueMode, value: value.value };
        typedMode.value = picked.mode;
        typedValue.value = picked.value;
      } else {
        typedMode.value = mode.value;
        typedValue.value = next as string;
      }
      unchanged.value = false;
      refusal.value = null;
    };
    const context: UseNumberingValueDialogReturn = {
      values: computed(() => ({ mode: mode.value, value: value.value })),
      errors: computed(() => (message.value ? { form: message.value } : {})),
      isEnabled: canApply,
      setValue,
      apply: handleApply,
      cancel: () => props.onClose(),
      numbering,
      preview,
      unchanged: keeps,
      fixed,
    };
    const renderParts = composition.provideContext(context);

    const modeOption = (
      option: NumberingValueMode,
      labelKey: TranslationKey,
      disabled: boolean
    ) => (
      <label class="docx-dialog__checkbox-row">
        <input
          type="radio"
          name={groupName}
          value={option}
          checked={mode.value === option}
          disabled={disabled}
          {...(option === 'continue' && continueReason.value
            ? { 'aria-describedby': continueHintId }
            : {})}
          onChange={() => setValue('mode', option)}
        />
        {t(labelKey)}
      </label>
    );

    return () => {
      if (!props.open) return null;
      const defaults = (
        <Fragment>
          <div data-docx-part="header" class="docx-dialog__header">
            <span data-docx-part="title" class="docx-dialog__title">
              {t('dialogs.numberingValue.title')}
            </span>
          </div>
          <div data-docx-part="body" class="docx-dialog__body">
            <fieldset
              data-docx-part="field"
              data-docx-field="mode"
              class="docx-dialog__fieldset"
              aria-label={t('dialogs.numberingValue.mode')}
              disabled={!numbering.value}
            >
              {modeOption('restart', 'dialogs.numberingValue.startNewList', false)}
              {modeOption(
                'continue',
                'dialogs.numberingValue.continueList',
                numbering.value?.continueValue == null
              )}
              {continueReason.value ? (
                <p
                  id={continueHintId}
                  data-docx-part="hint"
                  // Shown on hover or keyboard focus in the group; screen readers read it
                  // through the option's aria-describedby at any time.
                  class="docx-dialog__hint docx-dialog__hint--on-focus"
                >
                  {continueReason.value}
                </p>
              ) : null}
            </fieldset>
            <div data-docx-part="field" data-docx-field="value" class="docx-dialog__row">
              <label class="docx-dialog__label" for={valueId}>
                {t('dialogs.numberingValue.value')}
              </label>
              <input
                id={valueId}
                type="number"
                inputmode="numeric"
                class="docx-dialog__input"
                min={mode.value === 'continue' ? (numbering.value?.continueValue ?? 0) : 0}
                max={Math.max(NUMBERING_VALUE_MAX, numbering.value?.continueValue ?? 0)}
                // A list that counts past the largest value continues at its next number only.
                readonly={fixed.value}
                step={1}
                value={value.value}
                disabled={!numbering.value}
                aria-invalid={outcome.value.range ? true : undefined}
                // The value is what the dialog asks for, so it takes the focus.
                data-docx-autofocus=""
                aria-describedby={fixed.value ? `${fixedHintId} ${messageId}` : messageId}
                onInput={(event: Event) =>
                  setValue('value', (event.target as HTMLInputElement).value)
                }
              />
            </div>
            {fixed.value ? (
              <p id={fixedHintId} data-docx-part="hint" class="docx-dialog__hint">
                {localizeDisabledReason(numberingValueFixedReason, t)}
              </p>
            ) : null}
            <div data-docx-part="preview" class="docx-dialog__row" aria-live="polite">
              {preview.value === null
                ? null
                : t('dialogs.numberingValue.preview', { value: preview.value })}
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
              disabled={!canApply.value}
              onClick={handleApply}
            >
              {t('dialogs.numberingValue.submit')}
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
          kind="numberingValue"
          label={t('dialogs.numberingValue.title')}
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
              event.target.localName === 'input'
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
const NumberingValueDialogImpl = defineComponent({
  name: 'DocxEditorNumberingValueDialog',
  props: dialogProps,
  setup(props, { slots }) {
    return () => (props.open ? h(OpenNumberingValueDialog, { ...props }, slots) : null);
  },
});

/** The Set numbering value dialog with replaceable controls and layout. @public */
export const DocxEditorNumberingValueDialog = Object.assign(NumberingValueDialogImpl, {
  ...composition.parts,
  /** The typed value in the format of the item's level. */
  Preview: composition.part('Preview'),
});
