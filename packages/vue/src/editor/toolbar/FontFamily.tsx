import { usePickerKeyboard } from './usePickerKeyboard';
import { hostWindowOf, listenForOutsidePress } from '@docx-editor.dev/core/editor';
import { useDocxEditor } from '../context';
import {
  computed,
  defineComponent,
  inject,
  provide,
  ref,
  watch,
  type ComputedRef,
  type InjectionKey,
  type VNode,
} from 'vue';
import type { DocxEditorChildren } from '../../docx-editor-children';
import { useToolbarLabel } from './toolbar-context';
import { chromeControlForSlot, guardToolbarMousedown } from './ToolbarButton';
import { Slot } from './Slot';
import { useFontFamily, type UseFontFamilyResult } from './useFontFamily';

const FONT_CATEGORY: ReadonlyMap<string, 'sansSerif' | 'serif' | 'monospace'> = new Map([
  ['arial', 'sansSerif'],
  ['calibri', 'sansSerif'],
  ['helvetica', 'sansSerif'],
  ['verdana', 'sansSerif'],
  ['open sans', 'sansSerif'],
  ['roboto', 'sansSerif'],
  ['times new roman', 'serif'],
  ['georgia', 'serif'],
  ['cambria', 'serif'],
  ['garamond', 'serif'],
  ['courier new', 'monospace'],
  ['consolas', 'monospace'],
]);

const FONT_GROUPS = [
  { category: 'sansSerif', labelKey: 'font.sansSerif' },
  { category: 'serif', labelKey: 'font.serif' },
  { category: 'monospace', labelKey: 'font.monospace' },
  { category: 'other', labelKey: null },
] as const;

interface FontFamilyContextValue extends UseFontFamilyResult {
  readonly open: ComputedRef<boolean>;
  readonly setOpen: (next: boolean) => void;
}

const FontFamilyContextKey: InjectionKey<FontFamilyContextValue> = Symbol('FontFamilyContext');

function useFontFamilyContext(): FontFamilyContextValue | null {
  return inject(FontFamilyContextKey, null);
}

/** @public */
export interface FontFamilyPartProps {
  asChild?: boolean;
  className?: string;
  children?: DocxEditorChildren;
}

/** @public */
export interface FontFamilyProps extends FontFamilyPartProps {
  hidden?: boolean;
}

/** @public */
export interface FontFamilyItemProps extends FontFamilyPartProps {
  value: string;
}

const FontFamilyTrigger = defineComponent({
  name: 'FontFamilyTrigger',
  props: {
    asChild: { type: Boolean, default: undefined },
    className: { type: String, default: undefined },
  },
  setup(props, { slots }) {
    const context = useFontFamilyContext();
    const label = useToolbarLabel();
    return () => {
      if (!context) return null;
      const text = label(chromeControlForSlot('font.family')?.labelKey ?? 'font.family');
      const shared = {
        onClick: () => context.setOpen(!context.open.value),
        onMousedown: guardToolbarMousedown,
        disabled: !context.isEnabled.value,
        class: `docx-toolbar__font-family-trigger${props.className ? ` ${props.className}` : ''}`,
        ...(!context.isEnabled.value ? { 'data-disabled': '' } : {}),
        'aria-haspopup': 'listbox' as const,
        'aria-expanded': context.open.value,
        'aria-label': slots.default ? undefined : `${text}: ${context.value.value ?? '—'}`,
        title: text,
      };
      const display = slots.default?.() ?? [<span>{context.value.value ?? '—'}</span>];
      if (props.asChild) return <Slot {...shared}>{{ default: () => display }}</Slot>;
      return (
        <button type="button" {...shared}>
          {display}
        </button>
      );
    };
  },
});
(FontFamilyTrigger as { docxToolbarPart?: boolean }).docxToolbarPart = true;

const FontFamilyContent = defineComponent({
  name: 'FontFamilyContent',
  props: {
    asChild: { type: Boolean, default: undefined },
    className: { type: String, default: undefined },
  },
  setup(props, { slots }) {
    const context = useFontFamilyContext();
    const label = useToolbarLabel();
    const query = ref('');
    watch(
      () => context?.open.value,
      (open) => {
        if (!open) query.value = '';
      }
    );
    return () => {
      if (!context || !context.open.value) return null;
      const shared = {
        role: 'listbox' as const,
        tabindex: 0,
        'aria-label': label('font.selectAriaLabel'),
        // Anchoring, layering and colors all come from the core stylesheet — the popup
        // must sit in the overlay band, above ambient chrome like the navigation panel.
        class: `docx-toolbar__menu docx-toolbar__font-family-content${props.className ? ` ${props.className}` : ''}`,
      };
      let items: VNode[] | undefined;
      if (slots.default) {
        items = slots.default();
      } else {
        const grouped = FONT_GROUPS.map((group) => ({
          ...group,
          fonts: context.options.value.filter(
            (option) =>
              option.toLowerCase().includes(query.value.toLowerCase()) &&
              (FONT_CATEGORY.get(option.toLowerCase()) ?? 'other') === group.category
          ),
        })).filter((group) => group.fonts.length > 0);
        items = grouped.flatMap((group, index) => {
          const nodes: VNode[] = [];
          if (index > 0) {
            nodes.push(<div class="docx-toolbar__menu-separator" aria-hidden="true" />);
          }
          if (group.labelKey) {
            nodes.push(<div class="docx-toolbar__menu-label">{label(group.labelKey)}</div>);
          }
          for (const option of group.fonts) {
            nodes.push(<FontFamilyItem key={option} value={option} />);
          }
          return nodes;
        });
      }
      if (props.asChild) return <Slot {...shared}>{{ default: () => items }}</Slot>;
      if (slots.default) return <div {...shared}>{items}</div>;
      return (
        <div class={shared.class}>
          <input
            type="search"
            class="docx-toolbar__font-search"
            aria-label={label('font.search')}
            placeholder={label('font.search')}
            value={query.value}
            onInput={(event) => {
              query.value = (event.target as HTMLInputElement).value;
            }}
          />
          <div
            role="listbox"
            tabindex={0}
            aria-label={label('font.selectAriaLabel')}
            class="docx-toolbar__font-options"
          >
            {items}
          </div>
        </div>
      );
    };
  },
});

const FontFamilyItem = defineComponent({
  name: 'FontFamilyItem',
  props: {
    value: { type: String, required: true },
    asChild: { type: Boolean, default: undefined },
    className: { type: String, default: undefined },
  },
  setup(props, { slots }) {
    const editor = useDocxEditor();
    const context = useFontFamilyContext();
    return () => {
      if (!context) return null;
      const selected = context.value.value === props.value;
      const shared = {
        role: 'option' as const,
        tabindex: -1,
        'aria-selected': selected,
        ...(selected ? { 'data-selected': '' } : {}),
        onMousedown: guardToolbarMousedown,
        onClick: () => {
          context.setValue(props.value);
          context.setOpen(false);
          editor.value?.focus();
        },
        class: `docx-toolbar__font-family-item${props.className ? ` ${props.className}` : ''}`,
      };
      const display = slots.default?.() ?? [
        <span style={{ fontFamily: props.value }}>{props.value}</span>,
      ];
      if (props.asChild) return <Slot {...shared}>{{ default: () => display }}</Slot>;
      return (
        <button type="button" {...shared}>
          {display}
          {selected ? (
            <span class="docx-toolbar__menu-check" aria-hidden="true">
              ✓
            </span>
          ) : null}
        </button>
      );
    };
  },
});

/** @public */
export interface FontFamilyNamespace {
  (props: FontFamilyProps): VNode | null;
  readonly docxSlot: 'font.family';
  readonly Trigger: typeof FontFamilyTrigger;
  readonly Content: typeof FontFamilyContent;
  readonly Item: typeof FontFamilyItem;
}

const FontFamilyRoot = defineComponent({
  name: 'FontFamily',
  props: {
    hidden: { type: Boolean, default: undefined },
    asChild: { type: Boolean, default: undefined },
    className: { type: String, default: undefined },
  },
  setup(props, { slots }) {
    const state = useFontFamily();
    const open = ref(false);
    const rootRef = ref<HTMLDivElement | null>(null);
    usePickerKeyboard(rootRef, open);

    // Vue reads the computed options only when the list opens. Give the
    // browser a chance to cache its installed-font checks after first paint.
    // An earlier click still reads the complete list in the same render.
    watch(
      [rootRef, state.isEnabled],
      ([root, enabled], _, onCleanup) => {
        if (!root || !enabled || slots.default) return;
        const view = hostWindowOf(root);
        if (typeof view.requestIdleCallback !== 'function') return;
        const idle = view.requestIdleCallback(() => void state.options.value, { timeout: 100 });
        onCleanup(() => view.cancelIdleCallback(idle));
      },
      { flush: 'post' }
    );

    watch(open, (isOpen, _, onCleanup) => {
      if (!isOpen) return;
      onCleanup(
        listenForOutsidePress({
          popup: rootRef.value,
          close: () => {
            open.value = false;
          },
        })
      );
    });

    const context: FontFamilyContextValue = {
      ...state,
      open: computed(() => open.value),
      setOpen: (next) => {
        open.value = next;
      },
    };
    provide(FontFamilyContextKey, context);

    return () => {
      if (props.hidden) return null;
      const shared = {
        // The positioning context for the absolute Content comes from the core stylesheet.
        class: `docx-toolbar__font-family${props.className ? ` ${props.className}` : ''}`,
        'data-slot': 'font.family',
      };
      const body = slots.default?.() ?? [<FontFamilyTrigger />, <FontFamilyContent />];
      if (props.asChild) {
        return (
          <Slot {...shared} ref={rootRef}>
            {{ default: () => body }}
          </Slot>
        );
      }
      return (
        <div ref={rootRef} {...shared}>
          {body}
        </div>
      );
    };
  },
});

export const FontFamily = Object.assign(FontFamilyRoot, {
  docxSlot: 'font.family' as const,
  Trigger: FontFamilyTrigger,
  Content: FontFamilyContent,
  Item: FontFamilyItem,
}) as unknown as FontFamilyNamespace;

export { useFontFamily, type UseFontFamilyResult };
