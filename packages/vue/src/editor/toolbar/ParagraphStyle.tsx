import { useDocxEditor } from '../context';
import { listenForOutsidePress } from '@docx-editor.dev/core/editor';
import { usePickerKeyboard } from './usePickerKeyboard';
import {
  computed,
  defineComponent,
  inject,
  provide,
  ref,
  watch,
  type ComputedRef,
  type CSSProperties,
  type InjectionKey,
  type VNode,
} from 'vue';
import type { DocxEditorChildren } from '../../docx-editor-children';
import { useToolbarLabel } from './toolbar-context';
import { chromeControlForSlot, guardToolbarMousedown } from './ToolbarButton';
import { Slot } from './Slot';
import {
  useParagraphStyleState,
  type ParagraphStyleOption,
  type UseParagraphStyleStateReturn,
} from './useParagraphStyle';

function previewStyle(preview: ParagraphStyleOption['preview']): CSSProperties {
  const pt = preview.fontSizePt;
  return {
    ...(preview.fontFamily ? { fontFamily: preview.fontFamily } : {}),
    ...(pt ? { fontSize: `${Math.min(Math.max(pt, 9), 20)}px` } : {}),
    ...(preview.bold ? { fontWeight: 700 } : {}),
    ...(preview.italic ? { fontStyle: 'italic' } : {}),
    ...(preview.color ? { color: `#${preview.color}` } : {}),
  };
}

interface ParagraphStyleContextValue extends UseParagraphStyleStateReturn {
  readonly all: ComputedRef<boolean>;
  readonly setAll: (next: boolean) => void;
  readonly open: ComputedRef<boolean>;
  readonly setOpen: (next: boolean) => void;
}

const ParagraphStyleContextKey: InjectionKey<ParagraphStyleContextValue> =
  Symbol('ParagraphStyleContext');

function useParagraphStyleContext(): ParagraphStyleContextValue | null {
  return inject(ParagraphStyleContextKey, null);
}

/** @public */
export interface ParagraphStylePartProps {
  asChild?: boolean;
  className?: string;
  children?: DocxEditorChildren;
}

/** @public */
export interface ParagraphStyleProps extends ParagraphStylePartProps {
  hidden?: boolean;
}

/** @public */
export interface ParagraphStyleItemProps extends ParagraphStylePartProps {
  value: string;
}

const ParagraphStyleTrigger = defineComponent({
  name: 'ParagraphStyleTrigger',
  props: {
    asChild: { type: Boolean, default: undefined },
    className: { type: String, default: undefined },
  },
  setup(props, { slots }) {
    const context = useParagraphStyleContext();
    const label = useToolbarLabel();
    return () => {
      if (!context) return null;
      const control = chromeControlForSlot('styles.style');
      const text = label(control?.labelKey ?? 'styles.style');
      const disabled = !context.isEnabled.value && !context.list.value?.inspectionOnly;
      const shared = {
        onClick: () => context.setOpen(!context.open.value),
        onMousedown: guardToolbarMousedown,
        disabled,
        class: `docx-toolbar__style-trigger${props.className ? ` ${props.className}` : ''}`,
        ...(disabled ? { 'data-disabled': '' } : {}),
        'aria-haspopup': 'listbox' as const,
        'aria-expanded': context.open.value,

        title: text,
      };
      const display =
        slots.default?.() ??
        (context.value.value === null
          ? [<span>{control?.valueKey ? label(control.valueKey) : '—'}</span>]
          : [<span>{context.list.value?.currentName ?? context.value.value}</span>]);
      if (props.asChild) return <Slot {...shared}>{{ default: () => display }}</Slot>;
      return (
        <button type="button" {...shared}>
          {display}
        </button>
      );
    };
  },
});
(ParagraphStyleTrigger as { docxToolbarPart?: boolean }).docxToolbarPart = true;

const ParagraphStyleContent = defineComponent({
  name: 'ParagraphStyleContent',
  props: {
    asChild: { type: Boolean, default: undefined },
    className: { type: String, default: undefined },
  },
  setup(props, { slots }) {
    const context = useParagraphStyleContext();
    const label = useToolbarLabel();
    return () => {
      if (!context || !context.open.value) return null;
      const shared = {
        role: 'listbox' as const,
        tabindex: 0,
        'aria-label': label('styles.selectAriaLabel'),
        // Anchoring, layering and colors all come from the core stylesheet — the popup
        // must sit in the overlay band, above ambient chrome like the navigation panel.
        class: `docx-toolbar__menu docx-toolbar__style-content${props.className ? ` ${props.className}` : ''}`,
      };
      const items = slots.default?.() ?? (
        <>
          {context.list.value?.rows.map((row, i) =>
            'styleId' in row ? (
              <ParagraphStyleItem key={'style:' + row.styleId} value={row.styleId} />
            ) : (
              <div
                key={'reference:' + i}
                role="option"
                aria-disabled="true"
                aria-description={label('styles.reference')}
                title={label('styles.reference')}
                class="docx-toolbar__style-reference"
              >
                <span>{row.label}</span>
                <strong>{row.value}</strong>
              </div>
            )
          )}
          {(context.list.value?.canShowAll || context.all.value) && (
            <button
              type="button"
              class="docx-toolbar__style-filter"
              role="option"
              aria-selected="false"
              tabindex={-1}
              onMousedown={guardToolbarMousedown}
              onClick={(event: MouseEvent) => {
                const menu = (event.currentTarget as HTMLElement).parentElement;
                menu?.focus({ preventScroll: true });
                if (menu) menu.scrollTop = 0;
                context.setAll(!context.all.value);
              }}
            >
              {label(context.all.value ? 'styles.useFilter' : 'styles.showAll')}
            </button>
          )}
        </>
      );
      if (props.asChild) return <Slot {...shared}>{{ default: () => items }}</Slot>;
      return <div {...shared}>{items}</div>;
    };
  },
});

const ParagraphStyleItem = defineComponent({
  name: 'ParagraphStyleItem',
  props: {
    value: { type: String, required: true },
    asChild: { type: Boolean, default: undefined },
    className: { type: String, default: undefined },
  },
  setup(props, { slots }) {
    const context = useParagraphStyleContext();
    const editor = useDocxEditor();
    return () => {
      if (!context) return null;
      const selected = context.value.value === props.value;
      const option = context.options.value.find((entry) => entry.styleId === props.value);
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
        class: `docx-toolbar__style-item${props.className ? ` ${props.className}` : ''}`,
      };
      const display = slots.default?.() ?? [
        <span style={option ? previewStyle(option.preview) : undefined}>
          {option?.name ?? props.value}
        </span>,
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
export interface ParagraphStyleNamespace {
  (props: ParagraphStyleProps): VNode | null;
  readonly docxSlot: 'styles.style';
  readonly Trigger: typeof ParagraphStyleTrigger;
  readonly Content: typeof ParagraphStyleContent;
  readonly Item: typeof ParagraphStyleItem;
}

const ParagraphStyleRoot = defineComponent({
  name: 'ParagraphStyle',
  props: {
    hidden: { type: Boolean, default: undefined },
    asChild: { type: Boolean, default: undefined },
    className: { type: String, default: undefined },
  },
  setup(props, { slots }) {
    const open = ref(false);
    const all = ref(false);
    const state = useParagraphStyleState(
      computed(() => (!open.value ? 'current' : all.value ? 'all' : 'menu'))
    );
    const rootRef = ref<HTMLDivElement | null>(null);
    usePickerKeyboard(rootRef, open);

    watch(open, (isOpen, _, onCleanup) => {
      if (!isOpen) {
        all.value = false;
        return;
      }
      onCleanup(
        listenForOutsidePress({
          popup: rootRef.value,
          close: () => {
            open.value = false;
          },
        })
      );
    });

    const context: ParagraphStyleContextValue = {
      ...state,
      open: computed(() => open.value),
      all: computed(() => all.value),
      setAll: (next) => {
        all.value = next;
      },
      setOpen: (next) => {
        open.value = next;
      },
    };
    provide(ParagraphStyleContextKey, context);

    return () => {
      if (props.hidden) return null;
      const shared = {
        // The positioning context for the absolute Content comes from the core stylesheet.
        class: `docx-toolbar__style${props.className ? ` ${props.className}` : ''}`,
        'data-slot': 'styles.style',
      };
      const body = slots.default?.() ?? [<ParagraphStyleTrigger />, <ParagraphStyleContent />];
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

export const ParagraphStyle = Object.assign(ParagraphStyleRoot, {
  docxSlot: 'styles.style' as const,
  Trigger: ParagraphStyleTrigger,
  Content: ParagraphStyleContent,
  Item: ParagraphStyleItem,
}) as unknown as ParagraphStyleNamespace;

export {
  useParagraphStyle,
  type ParagraphStyleOption,
  type UseParagraphStyleResult,
} from './useParagraphStyle';
