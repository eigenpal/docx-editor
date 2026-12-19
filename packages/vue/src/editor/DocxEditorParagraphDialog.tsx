import type { DocxEditorChildren } from '../docx-editor-children';
import { isComposingKeyEvent, isHTMLElementNode } from '@docx-editor.dev/core/editor';
// The Paragraph dialog — the Vue twin of the React part. Alignment, indentation with its
// Special/By pair, spacing with its line-spacing rule and value, and the flags. The whole
// form is written back as ONE `setParagraphFormat` on OK, so the dialog is a single undo
// step. The host owns visibility (`open`/`onClose`); the engine owns everything else.

import {
  Fragment,
  computed,
  defineComponent,
  getCurrentInstance,
  ref,
  watch,
  type CSSProperties,
  type PropType,
  type Ref,
} from 'vue';
import {
  createDialogComposition,
  NativeDialog,
  useDialogGeneration,
  type DialogCustomizationProps,
  type UseDialogReturn,
} from './dialog-parts';
import { useTranslation } from '../i18n';
import { useParagraphFormat, type ParagraphTabStop } from './useParagraphFormat';
import {
  alignmentAfterDirectionChange,
  specialByAfterKindChange,
  changedFields,
  clampLineSpacingValue,
  lineSpacingLimits,
  mixedFieldsOf,
  NO_MIXED_FIELDS,
  seedFields,
  TAB_ALIGNMENT_LABELS,
  withTabStop,
  type ParagraphDialogFields,
  type ParagraphDialogMixed,
  type ParagraphFlagKey,
  type SpecialIndent,
  type TabAlignment,
  type TabLeaderName,
} from './paragraph-dialog-fields';
import { formatMeasurement, MEASUREMENT_UNIT_LABELS } from '@docx-editor.dev/core/editor';
import { useMeasurementUnit } from './measurement-unit-context';
import { MeasurementInput } from './MeasurementInput';
import { DialogNumberInput } from './dialog-number-input';

const composition = createDialogComposition<
  ParagraphDialogFields,
  Exclude<keyof ParagraphDialogFields, 'clearedAllTabStops'>
>('ParagraphDialog');
/** Paragraph draft state, mixed values, and actions. @public */
export interface UseParagraphDialogReturn extends UseDialogReturn<ParagraphDialogFields> {
  readonly mixed: Readonly<Ref<ParagraphDialogMixed>>;
}
/**
 * Access the current Paragraph draft and actions.
 *
 * Call it in a child of the dialog. It does not open the dialog. To open the dialog from your
 * own toolbar, keep its `open` state and render `DocxEditorParagraphDialog` with `open` and
 * `@close`. Take the button's enabled state from `useParagraphFormat().isEnabled`.
 *
 * @public
 */
export function useParagraphDialog(): UseParagraphDialogReturn {
  return composition.useContext() as UseParagraphDialogReturn;
}

/** Props for `DocxEditorParagraphDialog`. @public */
export interface DocxEditorParagraphDialogProps extends DialogCustomizationProps {
  open: boolean;
  onClose: () => void;
}

/** The Paragraph dialog, applied as one undoable command. @public */
const ParagraphDialogImpl = defineComponent({
  name: 'DocxEditorParagraphDialog',
  props: {
    children: Object as PropType<DocxEditorChildren>,
    open: { type: Boolean, required: true },
    onClose: { type: Function as PropType<() => void>, required: true },
    className: { type: String, default: undefined },
    style: Object as PropType<CSSProperties>,
    preset: { type: Boolean, default: true },
  },
  setup(props, { slots }) {
    const { t } = useTranslation();
    const currentGeneration = useDialogGeneration(() => props.open, props.onClose);
    const paragraph = useParagraphFormat();
    // Display only: every length below stays in twips, and only the fields convert.
    const { unit, locale } = useMeasurementUnit();

    const alignment = ref<'left' | 'center' | 'right' | 'justify'>('left');
    const direction = ref<'ltr' | 'rtl'>('ltr');
    const indentLeft = ref(0);
    const indentRight = ref(0);
    const special = ref<SpecialIndent>('none');
    const specialBy = ref(0);
    const spaceBefore = ref(0);
    const spaceAfter = ref(0);
    const lineRule = ref<'multiple' | 'exact' | 'atLeast'>('multiple');
    const lineValue = ref(1.08);
    const contextualSpacing = ref(false);
    const keepNext = ref(false);
    const keepLines = ref(false);
    const widowControl = ref(true);
    const pageBreakBefore = ref(false);
    const tabStops = ref<readonly ParagraphTabStop[]>([]);
    const clearedAllTabStops = ref(false);
    // `null` while the user has cleared the field: Set and Enter then add no stop.
    const newTabPosition = ref<number | null>(0);
    const newTabAlignment = ref<TabAlignment>('left');
    const newTabLeader = ref<TabLeaderName>('none');
    const seeded = ref(false);
    const seedRef = ref<ParagraphDialogFields | null>(null);
    const mixed = ref<ParagraphDialogMixed>(NO_MIXED_FIELDS);
    const indentUnknown = ref(false);
    /** What the selection disagreed about ON OPEN, against which `mixed` says what was resolved. */
    const seedMixed = ref<ParagraphDialogMixed>(NO_MIXED_FIELDS);
    // Reached through the instance rather than a template ref: this component's vnodes are
    // hoistable, and Vue refuses a `ref` on a hoisted vnode ("Missing ref owner context"),
    // which left the dialog opening unfocused and Escape doing nothing.
    const instance = getCurrentInstance();
    const refused = ref(false);
    // One prefix per mounted dialog, so a `<label for>` points at THIS dialog's input even
    // when a host renders two. Clicking a visible label is how a pointer user hits a small
    // control, and `aria-label` alone does not give them that. React uses `useId`; Vue has
    // no equivalent, and the instance uid is already unique per component.
    const fieldId = `docx-paragraph-${instance?.uid ?? 0}`;
    // Where focus goes on close. OK returns it to the document, so typing and undo work at
    // once: `editor.focus()` restores the caret the editor kept, offset-exact, and does not
    // scroll. Cancel and Escape return it to the control that opened the dialog. Read by the
    // frame as it unmounts, so it is a plain object, not reactive state.
    const returnToDocument = { value: false };
    /** Close after OK. */
    const closeToDocument = (): void => {
      returnToDocument.value = true;
      props.onClose();
    };
    // Clear the flag once the dialog closes, so a dialog that reopens before it can seed does
    // not send Cancel to the document. A post-flush watcher: the frame has unmounted and read
    // it by now, as in Page Setup.
    watch(
      () => props.open,
      (open) => {
        if (!open) returnToDocument.value = false;
      },
      { flush: 'post' }
    );
    // Seed from the selection when the dialog OPENS — not on every tick, or a concurrent
    // edit would fight the user's typing.
    watch(
      () => [props.open, paragraph.format.value] as const,
      ([open, format]) => {
        if (!open) {
          seeded.value = false;
          return;
        }
        if (seeded.value || format === null) return;
        returnToDocument.value = false;
        const seed = seedFields(format);
        alignment.value = seed.alignment;
        direction.value = seed.direction;
        indentLeft.value = seed.indentLeft;
        indentRight.value = seed.indentRight;
        special.value = seed.special;
        specialBy.value = seed.specialBy;
        spaceBefore.value = seed.spaceBefore;
        spaceAfter.value = seed.spaceAfter;
        lineRule.value = seed.lineRule;
        lineValue.value = seed.lineValue;
        // A `null` flag means the selection DISAGREES. The box opens unchecked and shows
        // indeterminate; `seedRef` remembers it so an untouched flag is not written.
        contextualSpacing.value = seed.contextualSpacing;
        keepNext.value = seed.keepNext;
        keepLines.value = seed.keepLines;
        widowControl.value = seed.widowControl;
        pageBreakBefore.value = seed.pageBreakBefore;
        tabStops.value = seed.tabStops;
        clearedAllTabStops.value = false;
        mixed.value = mixedFieldsOf(format);
        indentUnknown.value = format.indentUnknown;
        // The entry row is a scratch pad, not a setting: leaving "Decimal" or a leader on
        // it preloaded the next paragraph — and the next document — with a choice made
        // elsewhere.
        newTabPosition.value = 0;
        newTabAlignment.value = 'left';
        newTabLeader.value = 'none';
        seedMixed.value = mixed.value;
        refused.value = false;
        seedRef.value = seed;
        seeded.value = true;
        // Focus the panel so Escape reaches the overlay's key handler. Without it the
        // dialog cannot be dismissed from the keyboard until the user tabs into it.
      },
      { immediate: true }
    );

    /** Add or replace the stop at this position — "Set" replaces one already there. */
    /**
     * Add or replace the stop at this position — "Set" replaces one already there.
     *
     * A position of zero is not a stop: the field opens at 0, so pressing Set without
     * typing anything used to add a real `0 in` row that OK then wrote to the document.
     */
    const setTabStop = (): boolean => {
      if (newTabPosition.value === null) return false;
      const positionTwips = Math.round(newTabPosition.value);
      if (positionTwips <= 0) return false;
      mixed.value = { ...mixed.value, tabStops: false };
      tabStops.value = withTabStop(tabStops.value, {
        positionTwips,
        alignment: newTabAlignment.value,
        ...(newTabLeader.value !== 'none' ? { leader: newTabLeader.value } : {}),
      });
      newTabPosition.value = 0;
      newTabAlignment.value = 'left';
      newTabLeader.value = 'none';
      return true;
    };

    const handleApply = (): void => {
      if (!currentGeneration()) return;
      const seed = seedRef.value;
      const update =
        seed === null
          ? null
          : changedFields(
              seed,
              {
                alignment: alignment.value,
                direction: direction.value,
                indentLeft: indentLeft.value,
                indentRight: indentRight.value,
                special: special.value,
                specialBy: specialBy.value,
                spaceBefore: spaceBefore.value,
                spaceAfter: spaceAfter.value,
                lineRule: lineRule.value,
                lineValue: lineValue.value,
                contextualSpacing: contextualSpacing.value,
                keepNext: keepNext.value,
                keepLines: keepLines.value,
                widowControl: widowControl.value,
                pageBreakBefore: pageBreakBefore.value,
                tabStops: tabStops.value,
                clearedAllTabStops: clearedAllTabStops.value,
              },
              seedMixed.value,
              mixed.value
            );
      // Nothing moved, so there is nothing to write. Closing is the whole job.
      if (update === null) {
        closeToDocument();
        return;
      }
      // A refused write keeps the dialog OPEN rather than claiming a success that did not
      // happen. It has to SAY so — a dialog that swallows the OK and sits there looks
      // broken rather than refused.
      if (paragraph.apply(update)) {
        refused.value = false;
        closeToDocument();
        return;
      }
      refused.value = true;
    };

    // A new direction trades the leading and trailing edges, so the Alignment field follows
    // it and shows what OK will produce, the same result as the toolbar's direction buttons.
    const changeDirection = (next: 'ltr' | 'rtl'): void => {
      if (next !== direction.value && !seedMixed.value.direction && !seedMixed.value.alignment)
        alignment.value = alignmentAfterDirectionChange(alignment.value);
      direction.value = next;
    };
    // The preset field and a custom layout's `setValue('special', …)` share one rule for the length.
    const changeSpecial = (kind: SpecialIndent): void => {
      special.value = kind;
      specialBy.value = specialByAfterKindChange(kind, specialBy.value);
    };
    const fields = {
      alignment,
      direction,
      indentLeft,
      indentRight,
      special,
      specialBy,
      spaceBefore,
      spaceAfter,
      lineRule,
      lineValue,
      contextualSpacing,
      keepNext,
      keepLines,
      widowControl,
      pageBreakBefore,
      tabStops,
      clearedAllTabStops,
    };
    const renderParts = composition.provideContext({
      mixed,
      values: computed(
        () =>
          Object.fromEntries(
            Object.entries(fields).map(([key, value]) => [key, value.value])
          ) as unknown as ParagraphDialogFields
      ),
      errors: computed(() => (refused.value ? { form: t('dialogs.paragraph.refused') } : {})),
      isEnabled: paragraph.isEnabled,
      setValue: (name, value) => {
        if (name === 'direction') changeDirection(value as 'ltr' | 'rtl');
        else if (name === 'special') changeSpecial(value as SpecialIndent);
        else (fields[name] as { value: unknown }).value = value;
        if (name === 'lineRule')
          lineValue.value =
            value === seedRef.value?.lineRule
              ? seedRef.value.lineValue
              : value === 'multiple'
                ? 1.08
                : 12;
        const mixedName =
          name === 'lineRule' ? 'lineSpacing' : name === 'specialBy' ? 'special' : name;
        if (name !== 'lineValue') mixed.value = { ...mixed.value, [mixedName]: false };
      },
      apply: handleApply,
      cancel: props.onClose,
    } as UseParagraphDialogReturn);
    return () => {
      if (!props.open) return null;

      /**
       * Clear the mixed mark for one field, so what the control now shows is a decision.
       *
       * A number or select has no indeterminate state, so a disagreement renders as an
       * empty box. The moment the user picks something, the control means what it says —
       * and `changedFields` has to be told, or setting a mixed selection to the value it
       * was already displaying writes nothing and the paragraphs stay disagreeing.
       */
      // An indent the engine cannot place — a paragraph in a table cell — reads blank like
      // a disagreement but is not one, so it says so rather than claiming the selection is
      // mixed. The React twin carries the same helper; no gate compares the two dialogs.
      const blankLabel = (key: keyof ParagraphDialogMixed): string =>
        indentUnknown.value && (key === 'indentLeft' || key === 'indentRight' || key === 'special')
          ? t('dialogs.paragraph.notShown')
          : t('dialogs.paragraph.mixed');

      // No write when already resolved: a keystroke that keeps the length re-renders nothing.
      const resolve = (key: keyof ParagraphDialogMixed): void => {
        if (mixed.value[key]) mixed.value = { ...mixed.value, [key]: false };
      };
      /**
       * A cleared length field over a setting the selection disagreed about on open goes
       * back to that disagreement, so OK writes nothing for it rather than the last typed
       * length.
       */
      const restoreMixed = (
        key: 'indentLeft' | 'indentRight' | 'spaceBefore' | 'spaceAfter'
      ): void => {
        const seed = seedRef.value;
        if (!seedMixed.value[key] || seed === null) return;
        ({ indentLeft, indentRight, spaceBefore, spaceAfter })[key].value = seed[key];
        mixed.value = { ...mixed.value, [key]: true };
      };

      const lengthRow = (
        labelKey: 'beforeText' | 'afterText' | 'by' | 'tabPosition',
        value: number | null,
        set: (twips: number) => void,
        mixedKey?: 'indentLeft' | 'indentRight' | 'special'
      ) => (
        <div
          data-docx-part="field"
          data-docx-field={labelKey === 'by' ? 'specialBy' : (mixedKey ?? labelKey)}
          class="docx-dialog__row"
        >
          <label class="docx-dialog__label" for={`${fieldId}-${labelKey}`}>
            {t(`dialogs.paragraph.${labelKey}`)}
          </label>
          {/* No `min` on the indents: a negative indent is valid and moves the text past the
              margin. */}
          <MeasurementInput
            id={`${fieldId}-${labelKey}`}
            class="docx-dialog__input"
            {...(labelKey === 'by' || labelKey === 'tabPosition' ? { min: '0' } : {})}
            step="0.1"
            {...(labelKey === 'tabPosition' ? { 'data-docx-tab-entry': '' } : {})}
            unit={unit.value}
            // Empty, not a fabricated number, when the selection disagrees.
            twips={mixedKey && mixed.value[mixedKey] ? null : value}
            placeholder={mixedKey && mixed.value[mixedKey] ? blankLabel(mixedKey) : undefined}
            onLengthChange={(twips: number) => {
              if (mixedKey) resolve(mixedKey);
              set(twips);
            }}
            onEmpty={() => {
              // The By field shows only once a kind is chosen, which resolves `special`.
              if (mixedKey === 'indentLeft' || mixedKey === 'indentRight') restoreMixed(mixedKey);
              else if (labelKey === 'tabPosition') newTabPosition.value = null;
            }}
            aria-label={t(`dialogs.paragraph.${labelKey}`)}
          />
          <span class="docx-dialog__unit">{t(MEASUREMENT_UNIT_LABELS[unit.value])}</span>
        </div>
      );

      const pointRow = (
        labelKey: 'spaceBefore' | 'spaceAfter',
        value: number,
        set: (points: number) => void
      ) => (
        <div data-docx-part="field" data-docx-field={labelKey} class="docx-dialog__row">
          <label class="docx-dialog__label" for={`${fieldId}-${labelKey}`}>
            {t(`dialogs.paragraph.${labelKey}`)}
          </label>
          {/* An empty field writes nothing: blur shows the stored spacing again. */}
          <DialogNumberInput
            id={`${fieldId}-${labelKey}`}
            class="docx-dialog__input"
            min="0"
            step="1"
            value={mixed.value[labelKey] ? null : value}
            placeholder={mixed.value[labelKey] ? blankLabel(labelKey) : undefined}
            onValueChange={(points: number) => {
              resolve(labelKey);
              set(Math.max(0, points));
            }}
            onEmpty={() => restoreMixed(labelKey)}
            aria-label={t(`dialogs.paragraph.${labelKey}`)}
          />
          <span class="docx-dialog__unit">{t('dialogs.paragraph.unitPoints')}</span>
        </div>
      );

      const checkbox = (
        labelKey: ParagraphFlagKey,
        checked: boolean,
        set: (next: boolean) => void
      ) => (
        <label data-docx-part="field" data-docx-field={labelKey} class="docx-dialog__checkbox-row">
          <input
            type="checkbox"
            checked={checked}
            // A setting the selection disagrees about is INDETERMINATE, not unchecked —
            // unchecked would claim the paragraphs agree it is off. `indeterminate` is a
            // DOM property with no attribute, so it is bound with Vue's `.` prefix, which
            // patches it as a property rather than as markup.
            {...{ '.indeterminate': mixed.value[labelKey] }}
            onChange={(event) => {
              // Touching the box RESOLVES the disagreement: from here it means what it shows.
              mixed.value = { ...mixed.value, [labelKey]: false };
              set((event.target as HTMLInputElement).checked);
            }}
          />
          {t(`dialogs.paragraph.${labelKey}`)}
        </label>
      );

      // The overlay carries `.docx-editor` and the editor's dark state, because this dialog
      // teleports to the body and `--doc-*` tokens are scoped under that class — outside it
      // every token resolves to nothing, leaving a transparent panel over an undimmed page.
      // The dark state is copied from the live editor element rather than threaded through.
      const defaults = (
        <Fragment>
          <div data-docx-part="header" class="docx-dialog__header">
            <span data-docx-part="title" class="docx-dialog__title">
              {t('dialogs.paragraph.title')}
            </span>
          </div>
          <div data-docx-part="body" class="docx-dialog__body">
            <div class="docx-dialog__columns">
              <div class="docx-dialog__column">
                <div class="docx-dialog__section-label">{t('dialogs.paragraph.general')}</div>
                <div data-docx-part="field" data-docx-field="alignment" class="docx-dialog__row">
                  <label class="docx-dialog__label" for={`${fieldId}-alignment`}>
                    {t('dialogs.paragraph.alignment')}
                  </label>
                  <select
                    id={`${fieldId}-alignment`}
                    class="docx-dialog__select"
                    value={mixed.value.alignment ? '' : alignment.value}
                    onChange={(event) => {
                      resolve('alignment');
                      alignment.value = (event.target as HTMLSelectElement)
                        .value as typeof alignment.value;
                    }}
                    aria-label={t('dialogs.paragraph.alignment')}
                  >
                    {mixed.value.alignment ? (
                      <option value="">{t('dialogs.paragraph.mixed')}</option>
                    ) : null}
                    <option value="left">{t('dialogs.paragraph.alignLeft')}</option>
                    <option value="center">{t('dialogs.paragraph.alignCenter')}</option>
                    <option value="right">{t('dialogs.paragraph.alignRight')}</option>
                    <option value="justify">{t('dialogs.paragraph.alignJustify')}</option>
                  </select>
                </div>
                <div data-docx-part="field" data-docx-field="direction" class="docx-dialog__row">
                  <label class="docx-dialog__label" for={`${fieldId}-direction`}>
                    {t('dialogs.paragraph.direction')}
                  </label>
                  <select
                    id={`${fieldId}-direction`}
                    class="docx-dialog__select"
                    // Empty when the selection mixes directions, like Alignment.
                    value={mixed.value.direction ? '' : direction.value}
                    onChange={(event) => {
                      resolve('direction');
                      changeDirection((event.target as HTMLSelectElement).value as 'ltr' | 'rtl');
                    }}
                    aria-label={t('dialogs.paragraph.direction')}
                  >
                    {mixed.value.direction ? (
                      <option value="">{t('dialogs.paragraph.mixed')}</option>
                    ) : null}
                    <option value="rtl">{t('dialogs.paragraph.directionRtl')}</option>
                    <option value="ltr">{t('dialogs.paragraph.directionLtr')}</option>
                  </select>
                </div>

                <div class="docx-dialog__section-label">{t('dialogs.paragraph.indentation')}</div>
                {lengthRow(
                  'beforeText',
                  indentLeft.value,
                  (twips) => {
                    indentLeft.value = twips;
                  },
                  'indentLeft'
                )}
                {lengthRow(
                  'afterText',
                  indentRight.value,
                  (twips) => {
                    indentRight.value = twips;
                  },
                  'indentRight'
                )}
                <div data-docx-part="field" data-docx-field="special" class="docx-dialog__row">
                  <label class="docx-dialog__label" for={`${fieldId}-special`}>
                    {t('dialogs.paragraph.special')}
                  </label>
                  <select
                    id={`${fieldId}-special`}
                    class="docx-dialog__select"
                    value={mixed.value.special ? '' : special.value}
                    onChange={(event) => {
                      resolve('special');
                      changeSpecial((event.target as HTMLSelectElement).value as SpecialIndent);
                    }}
                    aria-label={t('dialogs.paragraph.special')}
                  >
                    {mixed.value.special ? <option value="">{blankLabel('special')}</option> : null}
                    <option value="none">{t('dialogs.paragraph.specialNone')}</option>
                    <option value="firstLine">{t('dialogs.paragraph.specialFirstLine')}</option>
                    <option value="hanging">{t('dialogs.paragraph.specialHanging')}</option>
                  </select>
                </div>
                {special.value !== 'none'
                  ? lengthRow(
                      'by',
                      specialBy.value,
                      (twips) => {
                        specialBy.value = Math.max(0, twips);
                      },
                      'special'
                    )
                  : null}

                <div data-docx-part="field" data-docx-field="tabStops">
                  <div class="docx-dialog__section-label">{t('dialogs.paragraph.tabStops')}</div>
                  {tabStops.value.length === 0 ? (
                    <div class="docx-dialog__note">
                      {/* An empty list over a MIXED selection would read as "none of these
                          paragraphs has a tab stop", which is the opposite of what is true. */}
                      {t(
                        mixed.value.tabStops
                          ? 'dialogs.paragraph.tabMixed'
                          : 'dialogs.paragraph.tabEmpty'
                      )}
                    </div>
                  ) : (
                    tabStops.value.map((stop) => (
                      <div key={stop.positionTwips} class="docx-dialog__row">
                        <span class="docx-dialog__label docx-dialog__tab-position">
                          {/* Unsuffixed keys are the inch forms; `Cm` keys are centimeters. */}
                          {t(
                            unit.value === 'cm'
                              ? 'dialogs.paragraph.tabPositionLabelCm'
                              : 'dialogs.paragraph.tabPositionLabel',
                            {
                              position: formatMeasurement(
                                stop.positionTwips,
                                unit.value,
                                locale.value
                              ),
                            }
                          )}
                        </span>
                        <span class="docx-dialog__tab-description">
                          {t(TAB_ALIGNMENT_LABELS[stop.alignment])}
                        </span>
                        <button
                          type="button"
                          class="docx-dialog__button"
                          onClick={() => {
                            tabStops.value = tabStops.value.filter((entry) => entry !== stop);
                          }}
                          // Unsuffixed keys are the inch forms; `Cm` keys are centimeters.
                          aria-label={t(
                            unit.value === 'cm'
                              ? 'dialogs.paragraph.tabRemoveAtCm'
                              : 'dialogs.paragraph.tabRemoveAt',
                            {
                              position: formatMeasurement(
                                stop.positionTwips,
                                unit.value,
                                locale.value
                              ),
                            }
                          )}
                        >
                          {t('dialogs.paragraph.tabRemove')}
                        </button>
                      </div>
                    ))
                  )}
                  {lengthRow('tabPosition', newTabPosition.value, (twips) => {
                    newTabPosition.value = Math.max(0, twips);
                  })}
                  <div class="docx-dialog__row">
                    <label class="docx-dialog__label" for={`${fieldId}-tabAlignment`}>
                      {t('dialogs.paragraph.tabAlignment')}
                    </label>
                    <select
                      id={`${fieldId}-tabAlignment`}
                      class="docx-dialog__select"
                      value={newTabAlignment.value}
                      onChange={(event) => {
                        newTabAlignment.value = (event.target as HTMLSelectElement)
                          .value as TabAlignment;
                      }}
                      aria-label={t('dialogs.paragraph.tabAlignment')}
                      data-docx-tab-entry=""
                    >
                      <option value="left">{t('dialogs.paragraph.tabAlignLeft')}</option>
                      <option value="center">{t('dialogs.paragraph.tabAlignCenter')}</option>
                      <option value="right">{t('dialogs.paragraph.tabAlignRight')}</option>
                      {/* No `bar`: it draws a vertical rule rather than stopping the caret, so the
                              engine neither paints it nor reports it back. Offering it here
                              would add a row that vanishes on OK. */}
                      <option value="decimal">{t('dialogs.paragraph.tabAlignDecimal')}</option>
                    </select>
                  </div>
                  <div class="docx-dialog__row">
                    <label class="docx-dialog__label" for={`${fieldId}-tabLeader`}>
                      {t('dialogs.paragraph.tabLeader')}
                    </label>
                    <select
                      id={`${fieldId}-tabLeader`}
                      class="docx-dialog__select"
                      value={newTabLeader.value}
                      onChange={(event) => {
                        newTabLeader.value = (event.target as HTMLSelectElement)
                          .value as TabLeaderName;
                      }}
                      aria-label={t('dialogs.paragraph.tabLeader')}
                      data-docx-tab-entry=""
                    >
                      <option value="none">{t('dialogs.paragraph.tabNone')}</option>
                      <option value="dot">{t('dialogs.paragraph.tabLeaderDot')}</option>
                      <option value="hyphen">{t('dialogs.paragraph.tabLeaderHyphen')}</option>
                      <option value="underscore">
                        {t('dialogs.paragraph.tabLeaderUnderscore')}
                      </option>
                    </select>
                  </div>
                  <div class="docx-dialog__row docx-dialog__row--actions">
                    <button type="button" class="docx-dialog__button" onClick={setTabStop}>
                      {t('dialogs.paragraph.tabAdd')}
                    </button>
                    <button
                      type="button"
                      class="docx-dialog__button"
                      onClick={() => {
                        // Over a MIXED list this is still a decision, even though the list already
                        // shows empty — `changedFields` needs the disagreement marked resolved.
                        mixed.value = { ...mixed.value, tabStops: false };
                        tabStops.value = [];
                      }}
                    >
                      {t('dialogs.paragraph.tabClearAll')}
                    </button>
                  </div>
                </div>
              </div>
              <div class="docx-dialog__column">
                <div class="docx-dialog__section-label">{t('dialogs.paragraph.spacing')}</div>
                {pointRow('spaceBefore', spaceBefore.value, (points) => {
                  spaceBefore.value = points;
                })}
                {pointRow('spaceAfter', spaceAfter.value, (points) => {
                  spaceAfter.value = points;
                })}
                <div data-docx-part="field" data-docx-field="lineRule" class="docx-dialog__row">
                  <label class="docx-dialog__label" for={`${fieldId}-lineSpacing`}>
                    {t('dialogs.paragraph.lineSpacing')}
                  </label>
                  <select
                    id={`${fieldId}-lineSpacing`}
                    class="docx-dialog__select"
                    value={mixed.value.lineSpacing ? '' : lineRule.value}
                    onChange={(event) => {
                      const next = (event.target as HTMLSelectElement)
                        .value as typeof lineRule.value;
                      // Picking a rule RESOLVES the disagreement — without this the select
                      // snapped back to blank and the value box stayed disabled forever, so a
                      // mixed line spacing could not be corrected at all.
                      resolve('lineSpacing');
                      lineRule.value = next;
                      // The value means LINES under Multiple and POINTS otherwise, so carrying
                      // 1.08 into "Exactly" would ask for a 1pt line box.
                      // Back to the rule it opened on means back to the value it opened
                      // on, or a user who picked "Exactly" and changed their mind would
                      // silently write 1.08 over the 1.15 their style supplies.
                      lineValue.value =
                        next === seedRef.value?.lineRule
                          ? seedRef.value.lineValue
                          : next === 'multiple'
                            ? 1.08
                            : 12;
                    }}
                    aria-label={t('dialogs.paragraph.lineSpacing')}
                  >
                    {mixed.value.lineSpacing ? (
                      <option value="">{t('dialogs.paragraph.mixed')}</option>
                    ) : null}
                    <option value="multiple">{t('dialogs.paragraph.ruleMultiple')}</option>
                    <option value="atLeast">{t('dialogs.paragraph.ruleAtLeast')}</option>
                    <option value="exact">{t('dialogs.paragraph.ruleExactly')}</option>
                  </select>
                </div>
                <div data-docx-part="field" data-docx-field="lineValue" class="docx-dialog__row">
                  <label class="docx-dialog__label" for={`${fieldId}-at`}>
                    {t('dialogs.paragraph.at')}
                  </label>
                  <DialogNumberInput
                    id={`${fieldId}-at`}
                    class="docx-dialog__input"
                    // No `resolve` on this box: a number cannot say whether it means lines or
                    // points. The rule select owns that, so until a rule is picked this is
                    // disabled — typing 16 here over a mixed selection used to write sixteen
                    // line-heights.
                    disabled={mixed.value.lineSpacing}
                    min={String(lineSpacingLimits(lineRule.value).min)}
                    max={String(lineSpacingLimits(lineRule.value).max)}
                    step={lineRule.value === 'multiple' ? '0.01' : '1'}
                    value={mixed.value.lineSpacing ? null : lineValue.value}
                    // A value out of range shows the nearest one it writes once the field
                    // loses focus; OK clamps it in `changedFields` too.
                    onBlur={() => {
                      lineValue.value = clampLineSpacingValue(lineRule.value, lineValue.value);
                    }}
                    // An empty box is not a value: the cleared field writes nothing, and blur
                    // shows the stored value again.
                    onValueChange={(next: number) => {
                      lineValue.value = next;
                    }}
                    aria-label={t('dialogs.paragraph.at')}
                  />
                  <span class="docx-dialog__unit">
                    {lineRule.value === 'multiple' ? '' : t('dialogs.paragraph.unitPoints')}
                  </span>
                </div>
                {checkbox('contextualSpacing', contextualSpacing.value, (next) => {
                  contextualSpacing.value = next;
                })}

                <div class="docx-dialog__section-label">{t('dialogs.paragraph.pagination')}</div>
                {checkbox('keepNext', keepNext.value, (next) => {
                  keepNext.value = next;
                })}
                {checkbox('widowControl', widowControl.value, (next) => {
                  widowControl.value = next;
                })}
                {checkbox('keepLines', keepLines.value, (next) => {
                  keepLines.value = next;
                })}
                {checkbox('pageBreakBefore', pageBreakBefore.value, (next) => {
                  pageBreakBefore.value = next;
                })}
              </div>
            </div>
          </div>
          <div data-docx-part="footer" class="docx-dialog__footer">
            {/* `role="alert"` so the refusal is announced, not just drawn. */}
            <span data-docx-part="error" role="alert" class="docx-dialog__error">
              {refused.value ? t('dialogs.paragraph.refused') : null}
            </span>
            <button
              data-docx-part="cancel"
              type="button"
              class="docx-dialog__button docx-dialog__cancel"
              onClick={props.onClose}
            >
              {t('dialogs.paragraph.cancel')}
            </button>
            <button
              data-docx-part="apply"
              type="button"
              class="docx-dialog__button docx-dialog__apply"
              disabled={!paragraph.isEnabled.value}
              onClick={handleApply}
            >
              {t('dialogs.paragraph.ok')}
            </button>
          </div>
        </Fragment>
      );
      return (
        <NativeDialog
          kind="paragraph"
          label={t('dialogs.paragraph.title')}
          onClose={props.onClose}
          returnToDocument={returnToDocument}
          class={props.className}
          style={props.style}
          onKeydown={(event: KeyboardEvent) => {
            if (
              event.key !== 'Enter' ||
              isComposingKeyEvent(event) ||
              (isHTMLElementNode(event.target) &&
                (event.target.localName === 'button' || event.target.localName === 'select'))
            )
              return;
            event.preventDefault();
            if (
              isHTMLElementNode(event.target) &&
              event.target.dataset.docxTabEntry !== undefined
            ) {
              setTabStop();
              return;
            }
            if (paragraph.isEnabled.value) handleApply();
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

/** Customizable Paragraph dialog. @public */
export const DocxEditorParagraphDialog = Object.assign(ParagraphDialogImpl, composition.parts);
