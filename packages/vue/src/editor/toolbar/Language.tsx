// The Language picker as a toolbar part, `DocxEditorToolbar.Language` (`review.language`). It
// sets `w:lang/@w:val` (ECMA-376 Part 1, §17.3.2.20) on the selected text. It is not in the
// default bar: the packaged chrome places it in the Review menu, and a host composes this part.

import { defineComponent, h, nextTick, ref, watch, type PropType, type VNode } from 'vue';
import { hostDocumentOf, listenForOutsidePress } from '@docx-editor.dev/core/editor';
import { useTranslation } from '../../i18n';
import { useLanguagePicker } from '../language-options-context';
import { useToolbarLabel } from './toolbar-context';
import { guardToolbarMousedown } from './ToolbarButton';
import { usePopupEscape } from './usePopupEscape';
import { Slot } from './Slot';

/** @public */
export type ToolbarLanguageProps = {
  className?: string;
  /** Render nothing: inside the default arrangement this removes the slot in place. */
  hidden?: boolean;
  /** Custom trigger icon. */
  icon?: VNode;
  /** Render the host's own element (the default slot) as the trigger. */
  asChild?: boolean;
};

/** The language picker. @public */
export const ToolbarLanguage = Object.assign(
  defineComponent({
    name: 'ToolbarLanguage',
    props: {
      class: { type: String, default: undefined },
      className: { type: String, default: undefined },
      hidden: { type: Boolean, default: undefined },
      icon: { type: Object as PropType<VNode>, default: undefined },
      asChild: { type: Boolean, default: undefined },
    },
    setup(props, { slots }) {
      const picker = useLanguagePicker();
      const open = ref(false);
      const rootRef = ref<HTMLDivElement | null>(null);
      const menuRef = ref<HTMLDivElement | null>(null);
      const label = useToolbarLabel();
      const { t } = useTranslation();
      let trigger: HTMLElement | null = null;

      watch(
        open,
        (isOpen, _, onCleanup) => {
          if (!isOpen) return;
          (
            menuRef.value?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ??
            menuRef.value?.querySelector<HTMLButtonElement>('[role="menuitemradio"]')
          )?.focus();
          onCleanup(
            listenForOutsidePress({
              popup: rootRef.value,
              close: () => {
                open.value = false;
              },
            })
          );
        },
        { flush: 'post' }
      );
      usePopupEscape(
        () => open.value,
        rootRef,
        (fromInside) => {
          open.value = false;
          if (fromInside) void nextTick(() => trigger?.focus());
        }
      );
      const onMenuKeyDown = (event: KeyboardEvent) => {
        const items = [
          ...(menuRef.value?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? []),
        ];
        const at = items.indexOf(hostDocumentOf(menuRef.value).activeElement as HTMLButtonElement);
        const move = (to: number) => {
          event.preventDefault();
          items[(to + items.length) % items.length]?.focus();
        };
        if (event.key === 'ArrowDown') move(at + 1);
        else if (event.key === 'ArrowUp') move(at - 1);
        else if (event.key === 'Home') move(0);
        else if (event.key === 'End') move(items.length - 1);
        else if (event.key === 'Tab') open.value = false;
      };

      return () => {
        if (props.hidden) return null;
        const text = label('language.label');
        const options = picker.options.value;
        const current = options.find((option) => option.selected);
        const className = props.className ?? props.class;
        const triggerProps = {
          ref: (element: unknown) => {
            trigger = (element as HTMLElement | null) ?? null;
          },
          type: 'button' as const,
          class: props.asChild ? className : 'docx-toolbar__picker',
          'data-slot': 'review.language',
          'aria-haspopup': 'menu' as const,
          'aria-expanded': open.value,
          'aria-label': text,
          disabled: !picker.isEnabled.value,
          ...(!picker.isEnabled.value ? { 'data-disabled': '' } : {}),
          title: picker.disabledReason.value ?? text,
          onMousedown: guardToolbarMousedown,
          onClick: () => {
            open.value = !open.value;
          },
        };
        return (
          <div
            ref={rootRef}
            class={`docx-toolbar__reviewers${className && !props.asChild ? ` ${className}` : ''}`}
            data-slot="review.language"
          >
            {props.asChild ? (
              h(Slot, triggerProps, slots.default)
            ) : (
              <button {...triggerProps}>
                {props.icon ?? null}
                <span class="docx-toolbar__picker-value">{current?.label ?? text}</span>
                <span class="docx-toolbar__picker-caret" aria-hidden="true">
                  ▾
                </span>
              </button>
            )}
            {open.value ? (
              <div
                ref={menuRef}
                class="docx-toolbar__reviewers-menu"
                role="menu"
                aria-label={text}
                onKeydown={onMenuKeyDown}
              >
                {options.map((option) => (
                  <button
                    key={option.tag}
                    type="button"
                    role="menuitemradio"
                    aria-checked={option.selected}
                    class="docx-toolbar__reviewer-item"
                    data-value={option.tag}
                    onMousedown={guardToolbarMousedown}
                    onClick={() => {
                      picker.setValue(option.tag);
                      open.value = false;
                    }}
                  >
                    <span class="docx-toolbar__menu-check" aria-hidden="true">
                      {option.selected ? '✓' : ''}
                    </span>
                    <span class="docx-toolbar__reviewer-name">{option.label}</span>
                    {option.hyphenates ? (
                      <span class="docx-language__hint">{t('language.hyphenates')}</span>
                    ) : null}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        );
      };
    },
  }),
  { docxSlot: 'review.language' as const }
);
