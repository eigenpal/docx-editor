// The Language picker as a toolbar part, `DocxEditor.Toolbar.Language` (`review.language`). It
// sets `w:lang/@w:val` (ECMA-376 Part 1, §17.3.2.20) on the selected text. It is not in the
// default bar: the packaged chrome places it in the Review menu, and a host composes this part.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { DocxEditorChildren } from '../../docx-editor-children';
import { hostDocumentOf, listenForOutsidePress } from '@docx-editor.dev/core/editor';
import { useTranslation } from '../../i18n';
import { useLanguagePicker } from '../language-options-context';
import { useToolbarLabel } from './toolbar-context';
import { guardToolbarMousedown } from './ToolbarButton';
import { usePopupEscape } from './usePopupEscape';
import { Slot } from './Slot';

/** Props for `DocxEditor.Toolbar.Language`. @public */
export type ToolbarLanguageProps = {
  className?: string;
  /** Render nothing: inside the default arrangement this removes the slot in place. */
  hidden?: boolean;
  /** Custom trigger icon. */
  icon?: DocxEditorChildren;
  /** Render the host's own element as the trigger; the part merges its props onto it. */
  asChild?: boolean;
  children?: DocxEditorChildren;
};

/** The language picker. @public */
export function ToolbarLanguage({
  className,
  hidden,
  icon,
  asChild,
  children,
}: ToolbarLanguageProps) {
  const picker = useLanguagePicker();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const label = useToolbarLabel();
  const { t } = useTranslation();

  useEffect(() => {
    if (!open) return undefined;
    (
      menuRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ??
      menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"]')
    )?.focus();
    return listenForOutsidePress({ popup: rootRef.current, close: () => setOpen(false) });
  }, [open]);
  usePopupEscape(open, rootRef, (fromInside) => {
    setOpen(false);
    if (fromInside) triggerRef.current?.focus();
  });
  const onMenuKeyDown = useCallback((event: React.KeyboardEvent): void => {
    const items = [
      ...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? []),
    ];
    const at = items.indexOf(hostDocumentOf(menuRef.current).activeElement as HTMLButtonElement);
    const move = (to: number): void => {
      event.preventDefault();
      items[(to + items.length) % items.length]?.focus();
    };
    if (event.key === 'ArrowDown') move(at + 1);
    else if (event.key === 'ArrowUp') move(at - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(items.length - 1);
    else if (event.key === 'Tab') setOpen(false);
  }, []);

  if (hidden) return null;
  const text = label('language.label');
  const current = picker.options.find((option) => option.selected);
  const trigger = {
    ref: triggerRef,
    type: 'button' as const,
    className: asChild ? className : 'docx-toolbar__picker',
    'data-slot': 'review.language',
    'aria-haspopup': 'menu' as const,
    'aria-expanded': open,
    'aria-label': text,
    disabled: !picker.isEnabled,
    ...(!picker.isEnabled ? { 'data-disabled': '' } : {}),
    title: picker.disabledReason ?? text,
    onMouseDown: guardToolbarMousedown,
    onClick: () => setOpen((value) => !value),
  };
  return (
    <div
      ref={rootRef}
      className={`docx-toolbar__reviewers${className && !asChild ? ` ${className}` : ''}`}
      data-slot="review.language"
    >
      {asChild ? (
        <Slot {...trigger}>{children}</Slot>
      ) : (
        <button {...trigger}>
          {icon}
          <span className="docx-toolbar__picker-value">{current?.label ?? text}</span>
          <span className="docx-toolbar__picker-caret" aria-hidden="true">
            ▾
          </span>
        </button>
      )}
      {open ? (
        <div
          ref={menuRef}
          className="docx-toolbar__reviewers-menu"
          role="menu"
          aria-label={text}
          onKeyDown={onMenuKeyDown}
        >
          {picker.options.map((option) => (
            <button
              key={option.tag}
              type="button"
              role="menuitemradio"
              aria-checked={option.selected}
              className="docx-toolbar__reviewer-item"
              data-value={option.tag}
              onMouseDown={guardToolbarMousedown}
              onClick={() => {
                picker.setValue(option.tag);
                setOpen(false);
              }}
            >
              <span className="docx-toolbar__menu-check" aria-hidden="true">
                {option.selected ? '✓' : ''}
              </span>
              <span className="docx-toolbar__reviewer-name">{option.label}</span>
              {option.hyphenates ? (
                <span className="docx-language__hint">{t('language.hyphenates')}</span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
ToolbarLanguage.docxSlot = 'review.language' as const;
