import { defineComponent, h, type PropType, type VNode } from 'vue';
import {
  runToolbarCommand,
  toolbarCommandState,
  type ChromeSlotId,
} from '@docx-editor.dev/core/editor';
import { localizeDisabledReason } from '@docx-editor.dev/i18n';
import { useTranslation } from '../../i18n';
import { useDocxEditor, useEditorStateTick } from '../context';
import { usePlatformShortcut } from '../usePlatformShortcut';
import { useEditorState } from '../useEditorState';
import { fileSaveMode } from '../menu/download';
import { mergeHostClass } from '../../lib/mergeHostClass';
import { useToolbarContext, useToolbarLabel } from './toolbar-context';
import { Slot } from './Slot';
import {
  ToolbarButton,
  chromeControlForSlot,
  chromeIcon,
  guardToolbarMousedown,
  type ToolbarButtonProps,
} from './ToolbarButton';

/** @public */
export type ToolbarPartProps = Omit<ToolbarButtonProps, 'slot'>;

/** @public */
export interface ToolbarPartComponent {
  docxSlot: ChromeSlotId;
}

/** @public */
export interface ToolbarSlotPartProps {
  class?: string;
  className?: string;
  /**
   * Render nothing: inside the default arrangement this removes the slot in place. A named
   * part is shorthand for the slot override, so `<Toolbar.Bold hidden />` is
   * `<Toolbar.Slot slotId="text.bold" hidden />`.
   */
  hidden?: boolean;
}

/** @public */
export interface ToolbarSlotPartComponent {
  docxSlot: ChromeSlotId;
}

function definePart(slot: ChromeSlotId) {
  const Part = defineComponent({
    name: `ToolbarPart_${slot.replace(/\./g, '_')}`,
    props: {
      class: { type: String, default: undefined },
      className: { type: String, default: undefined },
      hidden: { type: Boolean, default: undefined },
      asChild: { type: Boolean, default: undefined },
      icon: { type: Object as PropType<VNode>, default: undefined },
    },
    setup(props, { slots }) {
      return () => h(ToolbarButton, { slotId: slot, ...props }, slots);
    },
  });
  (Part as unknown as ToolbarPartComponent).docxSlot = slot;
  return Part;
}

export const ToolbarUndo = definePart('history.undo');
export const ToolbarRedo = definePart('history.redo');
export const ToolbarBold = definePart('text.bold');
export const ToolbarItalic = definePart('text.italic');
export const ToolbarUnderline = definePart('text.underline');
export const ToolbarStrike = definePart('text.strike');
export const ToolbarClearFormatting = definePart('format.clear');
export const ToolbarSuperscript = definePart('script.super');
export const ToolbarSubscript = definePart('script.sub');
export const ToolbarAlignLeft = definePart('alignment.left');
export const ToolbarAlignCenter = definePart('alignment.center');
export const ToolbarAlignRight = definePart('alignment.right');
export const ToolbarAlignJustify = definePart('alignment.justify');
export const ToolbarLeftToRight = definePart('direction.ltr');
export const ToolbarRightToLeft = definePart('direction.rtl');
export const ToolbarBulletList = definePart('list.bullet');
export const ToolbarNumberedList = definePart('list.numbered');
export const ToolbarOutdent = definePart('list.outdent');
export const ToolbarIndent = definePart('list.indent');
export { ToolbarTableInsert } from './TableInsert';
export { ToolbarAddComment } from './AddComment';
export const ToolbarComments = definePart('review.comments');
/** Automatic hyphenation for the document (`layout.hyphenation`), a toggle. */
export const ToolbarHyphenation = definePart('layout.hyphenation');

/** @public */
export const ToolbarLink = defineComponent({
  name: 'ToolbarLink',
  props: {
    class: { type: String, default: undefined },
    className: { type: String, default: undefined },
    hidden: { type: Boolean, default: undefined },
    asChild: { type: Boolean, default: undefined },
    icon: { type: Object as PropType<VNode>, default: undefined },
  },
  setup(props, { slots }) {
    const editorRef = useDocxEditor();
    const stateTick = useEditorStateTick();
    const label = useToolbarLabel();
    const shortcut = usePlatformShortcut();
    const { t } = useTranslation();
    return () => {
      if (props.hidden) return null;
      void stateTick.value;
      const state = toolbarCommandState(editorRef.value, 'text.link');
      const isEnabled = state.enabled;
      const disabledReason = localizeDisabledReason(state.disabledReason, t);
      const control = chromeControlForSlot('text.link');
      const text = shortcut(label(control?.labelKey ?? 'text.link'));
      const shared = {
        class: mergeHostClass('docx-toolbar__button', props.class, props.className),
        'data-slot': 'text.link',
        disabled: !isEnabled,
        ...(!isEnabled ? { 'data-disabled': '' } : {}),
        'aria-label': text,
        title: disabledReason ?? text,
        onMousedown: guardToolbarMousedown,
        onClick: () => runToolbarCommand(editorRef.value, 'text.link'),
      };
      const content = props.icon ?? slots.default?.() ?? chromeIcon(control?.paths);
      if (props.asChild) return h(Slot, shared, slots.default);
      return h('button', { type: 'button', ...shared }, content ?? undefined);
    };
  },
});
(ToolbarLink as unknown as ToolbarPartComponent).docxSlot = 'text.link';

/** @public */
export const ToolbarSave = defineComponent({
  name: 'ToolbarSave',
  props: {
    class: { type: String, default: undefined },
    className: { type: String, default: undefined },
    hidden: { type: Boolean, default: undefined },
  },
  setup(props) {
    const editorRef = useDocxEditor();
    const ctx = useToolbarContext();
    const label = useToolbarLabel();
    const saveMode = useEditorState(fileSaveMode);
    return () => {
      if (props.hidden) return null;
      const control = chromeControlForSlot('file.save');
      const text = label(control?.labelKey ?? 'file.save');
      const disabled = !editorRef.value || !ctx.value.onSave || saveMode.value !== 'save';
      return h(
        'button',
        {
          type: 'button',
          class: mergeHostClass('docx-toolbar__button', props.class, props.className),
          'data-slot': 'file.save',
          disabled,
          ...(disabled ? { 'data-disabled': '' } : {}),
          'aria-label': text,
          title: text,
          onMousedown: guardToolbarMousedown,
          onClick: () => {
            const editor = editorRef.value;
            if (editor && fileSaveMode(editor.snapshot()) === 'save') ctx.value.onSave?.();
          },
        },
        [chromeIcon(control?.paths)]
      );
    };
  },
});
(ToolbarSave as unknown as ToolbarSlotPartComponent).docxSlot = 'file.save';

/** @public */
export interface ToolbarSeparatorProps {
  class?: string;
  className?: string;
}

/** @public */
export const ToolbarSeparator = defineComponent({
  name: 'ToolbarSeparator',
  props: {
    class: { type: String, default: undefined },
    className: { type: String, default: undefined },
  },
  setup(props) {
    return () =>
      h('div', {
        role: 'separator',
        'aria-orientation': 'vertical',
        class: mergeHostClass('docx-toolbar__separator', props.class, props.className),
      });
  },
});

export type { ToolbarButtonProps };
