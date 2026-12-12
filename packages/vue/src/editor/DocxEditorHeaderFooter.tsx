import { computed, defineComponent, h, ref, watch, type CSSProperties, type PropType } from 'vue';
import {
  focusMenuItemForKey,
  isComposingKeyEvent,
  isHTMLElementNode,
  listenForOutsidePress,
  placeDropdownMenu,
} from '@docx-editor.dev/core/editor';
import type { EditorCommand } from '@docx-editor.dev/core/contracts/editor';
import { useTranslation } from '../i18n';
import type { TranslationKey } from '../i18n';
import { Z_INDEX } from '../styles/zIndex';
import { useDocxEditor } from './context';
import { useDialogHost } from './dialog-host';
import { guardToolbarMousedown } from './toolbar/ToolbarButton';
import { MEASUREMENT_UNIT_LABELS } from '@docx-editor.dev/core/editor';
import { MeasurementInput } from './MeasurementInput';
import { useMeasurementUnit } from './measurement-unit-context';
import { useHeaderFooterState, type HeaderFooterState } from './useHeaderFooterState';
import { useScopedChromeAnchor } from './useScopedChromeAnchor';
import { usePopupEscape } from './toolbar/usePopupEscape';
import { HeaderFooterLinkConfirm } from './HeaderFooterLinkConfirm';

/** Props for `DocxEditor.HeaderFooterChrome`. @public */
export interface DocxEditorHeaderFooterChromeProps {
  className?: string;
}

function regionLabelKey(
  editing: 'header' | 'footer',
  variant: 'default' | 'first' | 'even' | undefined
): TranslationKey {
  if (variant === 'first') {
    return editing === 'header' ? 'headerFooter.firstPageHeader' : 'headerFooter.firstPageFooter';
  }
  if (variant === 'even') {
    return editing === 'header' ? 'headerFooter.evenPageHeader' : 'headerFooter.evenPageFooter';
  }
  return editing === 'header' ? 'headerFooter.header' : 'headerFooter.footer';
}

const PAGE_FIELDS = [
  { field: 'PAGE', labelKey: 'headerFooter.insertPageNumber' },
  { field: 'NUMPAGES', labelKey: 'headerFooter.insertTotalPages' },
  { field: 'SECTIONPAGES', labelKey: 'headerFooter.insertSectionPages' },
  { field: 'PAGE_X_OF_Y', labelKey: 'headerFooter.insertPageXofY' },
] as const;

/** The Page numbers dialog's probe: whether the section's numbering can change. Never run. */
const PAGE_NUMBERS_PROBE: EditorCommand = { type: 'setPageNumbering', start: null };

function useCommandGate(command: EditorCommand) {
  const editorRef = useDocxEditor();
  return computed(() => {
    if (!editorRef.value) return { enabled: false, reason: 'editor is not ready' };
    const result = editorRef.value.can(command);
    return result.ok
      ? { enabled: true, reason: null }
      : { enabled: false, reason: result.reason ?? null };
  });
}

/**
 * One distance field of the options menu. It writes on blur, and only after an edit: a blur
 * that leaves the shown length, or an empty field, writes nothing and shows the stored length.
 */
const DistanceField = defineComponent({
  name: 'HeaderFooterDistanceField',
  props: {
    field: {
      type: String as PropType<'headerDistanceTwips' | 'footerDistanceTwips'>,
      required: true,
    },
    stored: { type: Number as PropType<number | undefined>, default: undefined },
    label: { type: String, required: true },
    /** Enter: the length is written; close the menu and return focus to the document. */
    onDone: { type: Function as PropType<() => void>, required: true },
  },
  setup(props) {
    const editorRef = useDocxEditor();
    // The typed length keeps the field on the typed text. `toWrite` is the length to write: an
    // empty field clears it but keeps the typed length, so the field does not refill mid-edit.
    const typed = ref<number | null>(null);
    let toWrite: number | null = null;
    const commit = (): void => {
      const twips = toWrite;
      toWrite = null;
      typed.value = null;
      // A length that reads as the shown one keeps the stored twips, so it writes nothing.
      if (twips === null || twips === props.stored || !editorRef.value) return;
      editorRef.value.exec({ type: 'setHeaderFooterOptions', [props.field]: twips });
    };
    return () => (
      <MeasurementInput
        min={0}
        step={0.01}
        aria-label={props.label}
        data-docx-menu-field=""
        twips={typed.value ?? props.stored ?? null}
        onLengthChange={(twips: number) => {
          // A distance is never negative, as in the other length fields.
          const length = Math.max(0, twips);
          typed.value = length;
          toWrite = length;
        }}
        onEmpty={() => {
          toWrite = null;
        }}
        onKeydown={(event: KeyboardEvent) => {
          if (event.key !== 'Enter' || isComposingKeyEvent(event)) return;
          event.preventDefault();
          commit();
          props.onDone();
        }}
        onBlur={commit}
      />
    );
  },
});

const OptionsMenu = defineComponent({
  name: 'HeaderFooterOptionsMenu',
  props: {
    state: { type: Object as PropType<HeaderFooterState>, required: true },
    onChromeMousedown: { type: Function as PropType<(event: MouseEvent) => void>, required: true },
  },
  setup(props) {
    const { t } = useTranslation();
    const editorRef = useDocxEditor();
    const open = ref(false);
    // Link to previous deletes this section's own header or footer, so the menu asks first.
    const confirmingLink = ref(false);
    const menuRef = ref<HTMLDivElement | null>(null);
    const panelRef = ref<HTMLDivElement | null>(null);
    const triggerRef = ref<HTMLButtonElement | null>(null);
    // The row that takes focus when the menu opens: the first, or the last after ArrowUp.
    let focusOnOpen: 'Home' | 'End' = 'Home';
    // Display only: the distances stay in twips, and only the fields convert.
    const { unit } = useMeasurementUnit();

    watch(open, (isOpen, _, onCleanup) => {
      if (!isOpen) return;
      onCleanup(
        listenForOutsidePress({
          popup: menuRef.value,
          close: () => {
            open.value = false;
          },
        })
      );
    });

    const titlePageCmd = computed((): EditorCommand => ({
      type: 'setHeaderFooterOptions',
      titlePage: !props.state.titlePage,
    }));
    const evenOddCmd = computed((): EditorCommand => ({
      type: 'setHeaderFooterOptions',
      evenAndOddHeaders: !props.state.evenAndOddHeaders,
    }));
    const linkCmd = computed((): EditorCommand => ({ type: 'linkHeaderFooterToPrevious' }));
    const unlinkCmd = computed((): EditorCommand => ({ type: 'unlinkHeaderFooterFromPrevious' }));
    const removeCmd = computed((): EditorCommand => ({
      type: 'removeHeaderFooter',
      position: props.state.editing!,
    }));

    // Back to the header or footer after Enter in a distance field, so typing and undo work
    // at once. The editor keeps its scope and caret, and `focus()` does not scroll.
    const finishInDocument = (): void => {
      open.value = false;
      editorRef.value?.focus();
    };

    // A menu command closes the menu, as a page field row does. A refused command keeps it
    // open, so the row still shows its reason.
    const runAndFinish = (command: EditorCommand): void => {
      if (editorRef.value?.exec(command).ok) finishInDocument();
    };
    // The menu button pattern (WAI-ARIA): the open menu takes focus on its first row, or on
    // its last after ArrowUp, so keys never reach the header or footer text behind it.
    const openMenu = (edge: 'Home' | 'End'): void => {
      focusOnOpen = edge;
      open.value = true;
    };
    watch(
      open,
      (isOpen) => {
        // It opens above its button when it does not fit below, as for a footer at the bottom
        // of the window, before it takes focus.
        const panel = panelRef.value;
        if (!isOpen || !panel) return;
        if (triggerRef.value) placeDropdownMenu(triggerRef.value, panel);
        focusMenuItemForKey(panel, focusOnOpen);
      },
      { flush: 'post' }
    );
    const onTriggerKeydown = (event: KeyboardEvent): void => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      openMenu(event.key === 'ArrowUp' ? 'End' : 'Home');
    };
    // ArrowDown, ArrowUp, Home, and End move between the rows. A distance field keeps them for
    // its number and its text. Tab closes the menu and returns to the header or footer, so it
    // never types a tab there. Enter toggles a checkbox row, as Space does.
    const onPanelKeydown = (event: KeyboardEvent): void => {
      if (isComposingKeyEvent(event) || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement;
      if (event.key === 'Tab') {
        event.preventDefault();
        finishInDocument();
      } else if (event.key === 'Enter' && target.matches('input[role="menuitemcheckbox"]')) {
        event.preventDefault();
        target.click();
      } else if (!target.matches('[data-docx-menu-field]')) {
        if (focusMenuItemForKey(panelRef.value, event.key)) event.preventDefault();
      }
    };

    // Escape closes only the menu. The header or footer stays open, with the caret where it
    // was, as for every other chrome popup. A second Escape leaves the header or footer.
    usePopupEscape(
      () => open.value,
      menuRef,
      (fromInside) => {
        open.value = false;
        if (fromInside) editorRef.value?.focus();
      }
    );

    const titlePageGate = useCommandGate(titlePageCmd.value);
    const evenOddGate = useCommandGate(evenOddCmd.value);
    const linkGate = useCommandGate(linkCmd.value);
    const unlinkGate = useCommandGate(unlinkCmd.value);
    const removeGate = useCommandGate(removeCmd.value);
    const pageNumbersGate = useCommandGate(PAGE_NUMBERS_PROBE);
    const dialogs = useDialogHost();

    return () => (
      <div ref={menuRef} class="docx-hf-chrome__options" onMousedown={props.onChromeMousedown}>
        <button
          ref={triggerRef}
          type="button"
          class="docx-context-bar__options-trigger"
          aria-expanded={open.value}
          aria-haspopup="menu"
          onClick={() => {
            if (open.value) open.value = false;
            else openMenu('Home');
          }}
          onKeydown={onTriggerKeydown}
          onMousedown={props.onChromeMousedown}
        >
          {t('headerFooter.options')}
        </button>
        {open.value ? (
          <div
            ref={panelRef}
            class="docx-hf-chrome__options-menu"
            role="menu"
            aria-label={t('headerFooter.options')}
            onMousedown={props.onChromeMousedown}
            onKeydown={onPanelKeydown}
          >
            {PAGE_FIELDS.map((item) => {
              const command: EditorCommand = { type: 'insertPageField', field: item.field };
              const gate = editorRef.value?.can(command);
              return (
                <button
                  key={item.field}
                  type="button"
                  role="menuitem"
                  class="docx-hf-chrome__menu-item"
                  disabled={!gate?.ok}
                  title={gate && !gate.ok ? gate.reason : undefined}
                  onClick={() => {
                    editorRef.value?.exec(command);
                    finishInDocument();
                  }}
                  onMousedown={props.onChromeMousedown}
                >
                  {t(item.labelKey)}
                </button>
              );
            })}
            {dialogs ? (
              <button
                type="button"
                role="menuitem"
                class="docx-hf-chrome__menu-item"
                disabled={!pageNumbersGate.value.enabled}
                title={pageNumbersGate.value.reason ?? undefined}
                onClick={() => {
                  open.value = false;
                  dialogs.open('pageNumbers', triggerRef.value);
                }}
                onMousedown={props.onChromeMousedown}
              >
                {t('toolbar.pageNumbers')}
              </button>
            ) : null}
            <div class="docx-hf-chrome__menu-separator" role="separator" />
            <label class="docx-hf-chrome__menu-row">
              <input
                type="checkbox"
                role="menuitemcheckbox"
                checked={props.state.titlePage === true}
                disabled={!titlePageGate.value.enabled}
                title={titlePageGate.value.reason ?? undefined}
                onChange={() => editorRef.value?.exec(titlePageCmd.value)}
              />
              <span>{t('headerFooter.differentFirstPage')}</span>
            </label>
            <label class="docx-hf-chrome__menu-row">
              <input
                type="checkbox"
                role="menuitemcheckbox"
                checked={props.state.evenAndOddHeaders === true}
                disabled={!evenOddGate.value.enabled}
                title={evenOddGate.value.reason ?? undefined}
                onChange={() => editorRef.value?.exec(evenOddCmd.value)}
              />
              <span>
                {t('headerFooter.differentOddEven')}
                <span class="docx-hf-chrome__menu-hint">
                  {t('headerFooter.differentOddEvenHint')}
                </span>
              </span>
            </label>
            <div class="docx-hf-chrome__menu-separator" role="separator" />
            {props.state.inherited ? (
              <button
                type="button"
                role="menuitem"
                class="docx-hf-chrome__menu-item"
                disabled={!unlinkGate.value.enabled}
                title={unlinkGate.value.reason ?? undefined}
                onClick={() => runAndFinish(unlinkCmd.value)}
                onMousedown={props.onChromeMousedown}
              >
                {t('headerFooter.unlinkFromPrevious')}
              </button>
            ) : (
              <button
                type="button"
                role="menuitem"
                class="docx-hf-chrome__menu-item"
                disabled={!linkGate.value.enabled}
                title={linkGate.value.reason ?? undefined}
                onClick={() => {
                  open.value = false;
                  confirmingLink.value = true;
                }}
                onMousedown={props.onChromeMousedown}
              >
                {t('headerFooter.linkToPrevious')}
              </button>
            )}
            <div class="docx-hf-chrome__menu-separator" role="separator" />
            <label class="docx-hf-chrome__menu-row docx-hf-chrome__menu-row--distance">
              <span>{t('headerFooter.headerDistance')}</span>
              <DistanceField
                field="headerDistanceTwips"
                stored={props.state.headerDistanceTwips}
                label={t('headerFooter.headerDistance')}
                onDone={finishInDocument}
              />
              <span class="docx-hf-chrome__unit">{t(MEASUREMENT_UNIT_LABELS[unit.value])}</span>
            </label>
            <label class="docx-hf-chrome__menu-row docx-hf-chrome__menu-row--distance">
              <span>{t('headerFooter.footerDistance')}</span>
              <DistanceField
                field="footerDistanceTwips"
                stored={props.state.footerDistanceTwips}
                label={t('headerFooter.footerDistance')}
                onDone={finishInDocument}
              />
              <span class="docx-hf-chrome__unit">{t(MEASUREMENT_UNIT_LABELS[unit.value])}</span>
            </label>
            <div class="docx-hf-chrome__menu-separator" role="separator" />
            <button
              type="button"
              role="menuitem"
              class="docx-hf-chrome__menu-item"
              disabled={!removeGate.value.enabled}
              title={removeGate.value.reason ?? undefined}
              onClick={() => runAndFinish(removeCmd.value)}
              onMousedown={props.onChromeMousedown}
            >
              {props.state.editing === 'header'
                ? t('headerFooter.removeHeader')
                : t('headerFooter.removeFooter')}
            </button>
            <div class="docx-hf-chrome__menu-separator" role="separator" />
            <button
              type="button"
              role="menuitem"
              class="docx-hf-chrome__menu-item"
              data-testid="docx-hf-close"
              onClick={() => {
                editorRef.value?.exec({ type: 'exitHeaderFooter' });
                finishInDocument();
              }}
              onMousedown={props.onChromeMousedown}
            >
              {t('common.close')}
            </button>
          </div>
        ) : null}
        {confirmingLink.value && props.state.editing ? (
          <HeaderFooterLinkConfirm
            position={props.state.editing}
            onClose={() => {
              confirmingLink.value = false;
            }}
          />
        ) : null}
      </div>
    );
  },
});

/**
 * Thin overlay while a header or footer scope is open: region label and contextual options.
 *
 * @public
 */
export const DocxEditorHeaderFooterChrome = defineComponent({
  name: 'DocxEditorHeaderFooterChrome',
  props: {
    className: { type: String, default: undefined },
  },
  setup(props) {
    const { t } = useTranslation();
    const state = useHeaderFooterState();
    const findActiveFurniture = (viewport: HTMLElement) =>
      viewport.querySelector<HTMLElement>('[data-docx-hf-active]');
    const anchor = useScopedChromeAnchor(findActiveFurniture, 'story-label');
    const onChromeMouseDown = guardToolbarMousedown;

    return () => {
      if (!state.value?.editing) return null;
      const regionKey = regionLabelKey(state.value.editing, state.value.variant);
      return h(
        'div',
        {
          ref: (el: unknown) => {
            anchor.ref(
              isHTMLElementNode(el) && el.localName === 'div' ? (el as HTMLDivElement) : null
            );
          },
          class: `docx-context-bar docx-hf-chrome${props.className ? ` ${props.className}` : ''}`,
          role: 'region',
          'aria-label': t('headerFooter.chromeAriaLabel'),
          'data-testid': 'docx-hf-chrome',
          onMousedown: onChromeMouseDown,
          style: { ...anchor.style.value, zIndex: Z_INDEX.hfInlineEditor } as CSSProperties,
        },
        [
          h('div', { class: 'docx-context-bar__label' }, [
            h('span', { class: 'docx-context-bar__title' }, t(regionKey)),
            state.value.inherited
              ? h(
                  'span',
                  {
                    class: 'docx-context-bar__status',
                    'data-testid': 'docx-hf-inherited',
                    title: t('headerFooter.sameAsPreviousHint'),
                  },
                  t('headerFooter.sameAsPrevious')
                )
              : null,
          ]),
          h(OptionsMenu, { state: state.value, onChromeMousedown: onChromeMouseDown }),
        ]
      );
    };
  },
});
