// Header/footer scope chrome — region label, inheritance warning, field inserts, options.
//
// UI-only overlay: no layout records, no canonical nodes. Reads reference-stable engine
// state via `useHeaderFooterState`; every action dispatches through `Editor.exec` or
// `useEditorCommand` (slot → command table). Double-click enter and Escape leave remain
// core-owned.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, MouseEvent, ReactElement } from 'react';
import type { EditorCommand } from '@docx-editor.dev/core/contracts/editor';
import { useTranslation } from '../i18n';
import type { TranslationKey } from '../i18n';
import { Z_INDEX } from '../styles/zIndex';
import { useDocxEditor } from './context';
import { guardToolbarMousedown } from './toolbar/ToolbarButton';
import { MeasurementInput } from './MeasurementInput';
import { useMeasurementUnit } from './measurement-unit-context';
import { useHeaderFooterState } from './useHeaderFooterState';
import { useScopedChromeAnchor } from './useScopedChromeAnchor';
import { usePopupEscape } from './toolbar/usePopupEscape';
import { HeaderFooterLinkConfirm } from './HeaderFooterLinkConfirm';
import { useDialogHost } from './dialog-host';
import {
  focusMenuItemForKey,
  isComposingKeyEvent,
  listenForOutsidePress,
  MEASUREMENT_UNIT_LABELS,
  placeDropdownMenu,
} from '@docx-editor.dev/core/editor';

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

function useCommandGate(command: EditorCommand): { enabled: boolean; reason: string | null } {
  const editor = useDocxEditor();
  return useMemo(() => {
    if (!editor) return { enabled: false, reason: 'editor is not ready' };
    const result = editor.can(command);
    return result.ok ? { enabled: true, reason: null } : { enabled: false, reason: result.reason };
  }, [editor, command]);
}

function OptionsMenu(props: {
  readonly state: NonNullable<ReturnType<typeof useHeaderFooterState>>;
  readonly onMouseDown: (event: MouseEvent) => void;
}): ReactElement {
  const { state, onMouseDown } = props;
  const { t } = useTranslation();
  const editor = useDocxEditor();
  const [open, setOpen] = useState(false);
  // Link to previous deletes this section's own header or footer, so the menu asks first.
  const [confirmingLink, setConfirmingLink] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  // The row that takes focus when the menu opens: the first, or the last after ArrowUp.
  const focusOnOpen = useRef<'Home' | 'End'>('Home');

  // Display only: the distances stay in twips, and only the fields convert.
  const { unit } = useMeasurementUnit();

  useEffect(() => {
    if (!open) return undefined;
    return listenForOutsidePress({ popup: menuRef.current, close: () => setOpen(false) });
  }, [open]);

  const titlePageCmd = useMemo(
    () => ({ type: 'setHeaderFooterOptions' as const, titlePage: !state.titlePage }),
    [state.titlePage]
  );
  const evenOddCmd = useMemo(
    () => ({
      type: 'setHeaderFooterOptions' as const,
      evenAndOddHeaders: !state.evenAndOddHeaders,
    }),
    [state.evenAndOddHeaders]
  );
  const linkCmd = useMemo(() => ({ type: 'linkHeaderFooterToPrevious' as const }), []);
  const unlinkCmd = useMemo(() => ({ type: 'unlinkHeaderFooterFromPrevious' as const }), []);
  const removeCmd = useMemo(
    () => ({
      type: 'removeHeaderFooter' as const,
      position: state.editing!,
    }),
    [state.editing]
  );

  // Back to the header or footer after Enter in a distance field, so typing and undo work
  // at once. The editor keeps its scope and caret, and `focus()` does not scroll.
  const finishInDocument = (): void => {
    setOpen(false);
    editor?.focus();
  };

  // A menu command closes the menu, as a page field row does. A refused command keeps it open,
  // so the row still shows its reason.
  const runAndFinish = (command: EditorCommand): void => {
    if (editor?.exec(command).ok) finishInDocument();
  };
  // The menu button pattern (WAI-ARIA): the open menu takes focus on its first row, or on its
  // last after ArrowUp, so keys never reach the header or footer text behind it.
  const openMenu = (edge: 'Home' | 'End'): void => {
    focusOnOpen.current = edge;
    setOpen(true);
  };
  // It opens above its button when it does not fit below, as for a footer at the bottom of the
  // window, before the paint and before it takes focus.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) return;
    if (triggerRef.current) placeDropdownMenu(triggerRef.current, panel);
    focusMenuItemForKey(panel, focusOnOpen.current);
  }, [open]);
  const onTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    openMenu(event.key === 'ArrowUp' ? 'End' : 'Home');
  };
  // ArrowDown, ArrowUp, Home, and End move between the rows. A distance field keeps them for
  // its number and its text. Tab closes the menu and returns to the header or footer, so it
  // never types a tab there. Enter toggles a checkbox row, as Space does.
  const onPanelKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (isComposingKeyEvent(event.nativeEvent) || event.altKey || event.ctrlKey || event.metaKey)
      return;
    const target = event.target as HTMLElement;
    if (event.key === 'Tab') {
      event.preventDefault();
      finishInDocument();
    } else if (event.key === 'Enter' && target.matches('input[role="menuitemcheckbox"]')) {
      event.preventDefault();
      target.click();
    } else if (!target.matches('[data-docx-menu-field]')) {
      if (focusMenuItemForKey(panelRef.current, event.key)) event.preventDefault();
    }
  };

  // Escape closes only the menu. The header or footer stays open, with the caret where it
  // was, as for every other chrome popup. A second Escape leaves the header or footer.
  usePopupEscape(open, menuRef, (fromInside) => {
    setOpen(false);
    if (fromInside) editor?.focus();
  });

  const titlePageGate = useCommandGate(titlePageCmd);
  const pageNumbersGate = useCommandGate(PAGE_NUMBERS_PROBE);
  const dialogs = useDialogHost();
  const evenOddGate = useCommandGate(evenOddCmd);
  const linkGate = useCommandGate(linkCmd);
  const unlinkGate = useCommandGate(unlinkCmd);
  const removeGate = useCommandGate(removeCmd);

  return (
    <div ref={menuRef} className="docx-hf-chrome__options" onMouseDown={onMouseDown}>
      <button
        ref={triggerRef}
        type="button"
        className="docx-context-bar__options-trigger"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => (open ? setOpen(false) : openMenu('Home'))}
        onKeyDown={onTriggerKeyDown}
        onMouseDown={onMouseDown}
      >
        {t('headerFooter.options')}
      </button>
      {open ? (
        <div
          ref={panelRef}
          className="docx-hf-chrome__options-menu"
          role="menu"
          aria-label={t('headerFooter.options')}
          onMouseDown={onMouseDown}
          onKeyDown={onPanelKeyDown}
        >
          {PAGE_FIELDS.map((item) => {
            const command: EditorCommand = { type: 'insertPageField', field: item.field };
            const gate = editor?.can(command);
            return (
              <button
                key={item.field}
                type="button"
                role="menuitem"
                className="docx-hf-chrome__menu-item"
                disabled={!gate?.ok}
                title={gate && !gate.ok ? gate.reason : undefined}
                onClick={() => {
                  editor?.exec(command);
                  finishInDocument();
                }}
                onMouseDown={onMouseDown}
              >
                {t(item.labelKey)}
              </button>
            );
          })}
          {dialogs ? (
            <button
              type="button"
              role="menuitem"
              className="docx-hf-chrome__menu-item"
              disabled={!pageNumbersGate.enabled}
              title={pageNumbersGate.reason ?? undefined}
              onClick={() => {
                setOpen(false);
                dialogs.open('pageNumbers', triggerRef.current);
              }}
              onMouseDown={onMouseDown}
            >
              {t('toolbar.pageNumbers')}
            </button>
          ) : null}
          <div className="docx-hf-chrome__menu-separator" role="separator" />
          <label className="docx-hf-chrome__menu-row">
            <input
              type="checkbox"
              role="menuitemcheckbox"
              checked={state.titlePage === true}
              disabled={!titlePageGate.enabled}
              title={titlePageGate.reason ?? undefined}
              onChange={() => editor?.exec(titlePageCmd)}
            />
            <span>{t('headerFooter.differentFirstPage')}</span>
          </label>
          <label className="docx-hf-chrome__menu-row">
            <input
              type="checkbox"
              role="menuitemcheckbox"
              checked={state.evenAndOddHeaders === true}
              disabled={!evenOddGate.enabled}
              title={evenOddGate.reason ?? undefined}
              onChange={() => editor?.exec(evenOddCmd)}
            />
            <span>
              {t('headerFooter.differentOddEven')}
              <span className="docx-hf-chrome__menu-hint">
                {t('headerFooter.differentOddEvenHint')}
              </span>
            </span>
          </label>
          <div className="docx-hf-chrome__menu-separator" role="separator" />
          {state.inherited ? (
            <button
              type="button"
              role="menuitem"
              className="docx-hf-chrome__menu-item"
              disabled={!unlinkGate.enabled}
              title={unlinkGate.reason ?? undefined}
              onClick={() => runAndFinish(unlinkCmd)}
              onMouseDown={onMouseDown}
            >
              {t('headerFooter.unlinkFromPrevious')}
            </button>
          ) : (
            <button
              type="button"
              role="menuitem"
              className="docx-hf-chrome__menu-item"
              disabled={!linkGate.enabled}
              title={linkGate.reason ?? undefined}
              onClick={() => {
                setOpen(false);
                setConfirmingLink(true);
              }}
              onMouseDown={onMouseDown}
            >
              {t('headerFooter.linkToPrevious')}
            </button>
          )}
          <div className="docx-hf-chrome__menu-separator" role="separator" />
          <label className="docx-hf-chrome__menu-row docx-hf-chrome__menu-row--distance">
            <span>{t('headerFooter.headerDistance')}</span>
            <DistanceField
              field="headerDistanceTwips"
              stored={state.headerDistanceTwips}
              label={t('headerFooter.headerDistance')}
              onDone={finishInDocument}
            />
            <span className="docx-hf-chrome__unit">{t(MEASUREMENT_UNIT_LABELS[unit])}</span>
          </label>
          <label className="docx-hf-chrome__menu-row docx-hf-chrome__menu-row--distance">
            <span>{t('headerFooter.footerDistance')}</span>
            <DistanceField
              field="footerDistanceTwips"
              stored={state.footerDistanceTwips}
              label={t('headerFooter.footerDistance')}
              onDone={finishInDocument}
            />
            <span className="docx-hf-chrome__unit">{t(MEASUREMENT_UNIT_LABELS[unit])}</span>
          </label>
          <div className="docx-hf-chrome__menu-separator" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="docx-hf-chrome__menu-item"
            disabled={!removeGate.enabled}
            title={removeGate.reason ?? undefined}
            onClick={() => runAndFinish(removeCmd)}
            onMouseDown={onMouseDown}
          >
            {state.editing === 'header'
              ? t('headerFooter.removeHeader')
              : t('headerFooter.removeFooter')}
          </button>
          <div className="docx-hf-chrome__menu-separator" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="docx-hf-chrome__menu-item"
            data-testid="docx-hf-close"
            onClick={() => {
              editor?.exec({ type: 'exitHeaderFooter' });
              finishInDocument();
            }}
            onMouseDown={onMouseDown}
          >
            {t('common.close')}
          </button>
        </div>
      ) : null}
      {confirmingLink && state.editing ? (
        <HeaderFooterLinkConfirm
          position={state.editing}
          onClose={() => setConfirmingLink(false)}
        />
      ) : null}
    </div>
  );
}

/**
 * Thin overlay while a header or footer scope is open: region label and contextual options.
 * Mount beside `DocxEditor.Content`.
 *
 * @public
 */
export function DocxEditorHeaderFooterChrome({
  className,
}: DocxEditorHeaderFooterChromeProps): ReactElement | null {
  const { t } = useTranslation();
  const state = useHeaderFooterState();
  const findActiveFurniture = useCallback(
    (viewport: HTMLElement) => viewport.querySelector<HTMLElement>('[data-docx-hf-active]'),
    []
  );
  const anchor = useScopedChromeAnchor(findActiveFurniture, 'story-label');

  const onChromeMouseDown = guardToolbarMousedown;

  if (!state?.editing) return null;

  const regionKey = regionLabelKey(state.editing, state.variant);

  return (
    <div
      ref={anchor.ref}
      className={`docx-context-bar docx-hf-chrome${className ? ` ${className}` : ''}`}
      role="region"
      aria-label={t('headerFooter.chromeAriaLabel')}
      data-testid="docx-hf-chrome"
      onMouseDown={onChromeMouseDown}
      style={{ ...anchor.style, zIndex: Z_INDEX.hfInlineEditor } as CSSProperties}
    >
      <div className="docx-context-bar__label">
        <span className="docx-context-bar__title">{t(regionKey)}</span>
        {state.inherited ? (
          <span
            className="docx-context-bar__status"
            data-testid="docx-hf-inherited"
            title={t('headerFooter.sameAsPreviousHint')}
          >
            {t('headerFooter.sameAsPrevious')}
          </span>
        ) : null}
      </div>
      <OptionsMenu state={state} onMouseDown={onChromeMouseDown} />
    </div>
  );
}

/**
 * One distance field of the options menu. It writes on blur, and only after an edit: a blur
 * that leaves the shown length, or an empty field, writes nothing and shows the stored length.
 * Enter writes the length, closes the menu, and returns focus to the header or footer.
 */
function DistanceField(props: {
  readonly field: 'headerDistanceTwips' | 'footerDistanceTwips';
  readonly stored: number | undefined;
  readonly label: string;
  readonly onDone: () => void;
}): ReactElement {
  const { field, stored, label, onDone } = props;
  const editor = useDocxEditor();
  // The typed length keeps the field on the typed text. The ref is the length to write: an
  // empty field clears it but keeps the typed length, so the field does not refill mid-edit.
  const [typed, setTyped] = useState<number | null>(null);
  const toWrite = useRef<number | null>(null);
  const commit = (): void => {
    const twips = toWrite.current;
    toWrite.current = null;
    setTyped(null);
    // A length that reads as the shown one keeps the stored twips, so it writes nothing.
    if (twips === null || twips === stored || !editor) return;
    editor.exec({ type: 'setHeaderFooterOptions', [field]: twips });
  };
  return (
    <MeasurementInput
      min={0}
      step={0.01}
      aria-label={label}
      data-docx-menu-field=""
      twips={typed ?? stored ?? null}
      onLengthChange={(twips) => {
        // A distance is never negative, as in the other length fields.
        const length = Math.max(0, twips);
        setTyped(length);
        toWrite.current = length;
      }}
      onEmpty={() => {
        toWrite.current = null;
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || isComposingKeyEvent(event.nativeEvent)) return;
        event.preventDefault();
        commit();
        onDone();
      }}
      onBlur={commit}
    />
  );
}
