// The Vue twin of the React field update notice: the bar that shows when the open document
// asks for a field update (`w:updateFields`, ECMA-376 Part 1, §17.15.1.90, or `w:dirty`,
// §17.16.18, §17.16.19, on a REF-family or TOC field, §17.16.5.68). The editor never updates
// fields on open.

import { defineComponent, h, mergeProps, ref, type CSSProperties, type PropType } from 'vue';
import type { EditorCommand, EditorSnapshot } from '@docx-editor.dev/core/contracts/editor';
import type { TFunction } from '@docx-editor.dev/i18n';
import { useTranslation } from '../i18n';
import { useDocxEditor } from './context';
import { useEditorCommand } from './useEditorCommand';
import { useEditorState } from './useEditorState';

const UPDATE_ALL: EditorCommand = { type: 'updateFields', scope: 'document' };
// Hidden in the viewing mode, where no update can run.
const selectRequested = (snapshot: EditorSnapshot): boolean =>
  (snapshot.fieldUpdate?.requested ?? false) && snapshot.editingMode !== 'viewing';

/** Props for `DocxEditor.FieldUpdateNotice`. @public */
export interface DocxEditorFieldUpdateNoticeProps {
  /** Appended after the default notice classes. */
  className?: string;
  /** Inline presentation overrides for the notice element. */
  style?: CSSProperties;
  /** Translator override; defaults to the ambient locale context. */
  t?: TFunction;
}

const barProps = {
  className: { type: String, default: undefined },
  style: { type: Object as PropType<CSSProperties>, default: undefined },
  t: { type: Function as PropType<TFunction>, default: undefined },
};

/**
 * The visible bar. A component of its own, so the command state, which plans the update,
 * is read only while the bar shows.
 */
const FieldUpdateBar = defineComponent({
  name: 'DocxEditorFieldUpdateBar',
  inheritAttrs: false,
  props: {
    ...barProps,
    onDismiss: { type: Function as PropType<() => void>, required: true },
  },
  setup(props, { attrs }) {
    const editorRef = useDocxEditor();
    const cmd = useEditorCommand(UPDATE_ALL);
    const { t: ambient } = useTranslation();
    // A press on chrome must not take the caret from the page.
    const keepCaret = (event: MouseEvent) => event.preventDefault();
    return () => {
      const t = props.t ?? ambient;
      const reason = cmd.disabledReason.value;
      return h(
        'div',
        mergeProps(attrs, {
          class: props.className
            ? `docx-notice-bar docx-field-update-notice ${props.className}`
            : 'docx-notice-bar docx-field-update-notice',
          role: 'status',
          'aria-label': t('fieldUpdate.ariaLabel'),
          ...(props.style ? { style: props.style } : {}),
        }),
        [
          h('span', { class: 'docx-font-notice__text' }, t('fieldUpdate.message')),
          h(
            'button',
            {
              type: 'button',
              class: 'docx-font-notice__dismiss',
              disabled: !cmd.isEnabled.value,
              ...(reason ? { title: reason } : {}),
              onMousedown: keepCaret,
              onClick: () => editorRef.value?.exec(UPDATE_ALL),
            },
            t('fieldUpdate.update')
          ),
          h(
            'button',
            {
              type: 'button',
              class: 'docx-font-notice__dismiss',
              onMousedown: keepCaret,
              onClick: () => props.onDismiss(),
            },
            t('fieldUpdate.dismiss')
          ),
        ]
      );
    };
  },
});

/**
 * Field update notice. Shown when the document asks for its fields to be updated when it
 * opens. Update fields rebuilds every table of contents in the body and updates every REF,
 * NOTEREF, and PAGEREF field, as one undo step. Fields that the editor cannot compute keep
 * their saved results.
 *
 * @public
 */
export const DocxEditorFieldUpdateNotice = defineComponent({
  name: 'DocxEditorFieldUpdateNotice',
  inheritAttrs: false,
  props: barProps,
  setup(props, { attrs }) {
    const editorRef = useDocxEditor();
    // The loaded document that asks, or null. A new document is a new value, so Dismiss holds
    // for one document only and another document that asks shows the bar again.
    const asking = useEditorState((snapshot: EditorSnapshot) =>
      selectRequested(snapshot) ? (editorRef.value?.getDocumentHandle().loadId ?? '') : null
    );
    const dismissedFor = ref<string | null>(null);
    const dismiss = () => {
      dismissedFor.value = asking.value;
    };
    return () =>
      asking.value === null || dismissedFor.value === asking.value
        ? null
        : h(FieldUpdateBar, {
            ...attrs,
            className: props.className,
            style: props.style,
            t: props.t,
            onDismiss: dismiss,
          });
  },
});
