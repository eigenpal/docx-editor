import {
  defineComponent,
  h,
  mergeProps,
  ref,
  watch,
  type CSSProperties,
  type PropType,
  type SlotsType,
  type VNode,
} from 'vue';
import type { EditorRefusalEvent, EditorSnapshot } from '@docx-editor.dev/core/contracts/editor';
import { editorHostWindow } from '@docx-editor.dev/core/editor';
import { localizeDisabledReason, type TFunction } from '@docx-editor.dev/i18n';
import type { DocxEditorChildren } from '../docx-editor-children';
import { useTranslation } from '../i18n';
import { useDocxEditor } from './context';
import { useEditorEvent } from './useEditorEvent';
import { useEditorState } from './useEditorState';

/** How long a refusal stays on screen when nothing else clears it. */
export const REFUSAL_NOTICE_MS = 6000;

const selectLocked = (snapshot: EditorSnapshot): boolean => Boolean(snapshot.writeLock);

/**
 * What a custom refusal notice receives.
 *
 * @public
 */
export interface DocxEditorRefusalNoticeContext {
  /** The refused action: the engine's English `reason` and its `source`. */
  readonly refusal: EditorRefusalEvent;
  /** The packaged message for `refusal.reason`, already translated. */
  readonly message: string;
  /** Hide the notice now. */
  readonly dismiss: () => void;
}

/** Props for `DocxEditorRefusalNotice`. @public */
export interface DocxEditorRefusalNoticeProps {
  className?: string;
  style?: CSSProperties;
  t?: TFunction;
  /**
   * Your own notice, in place of the packaged one. The default slot does the same and wins
   * over this prop. It renders while a refusal shows.
   */
  children?: (context: DocxEditorRefusalNoticeContext) => DocxEditorChildren;
}

/**
 * The notice that says why the editor refused the reader's last action (the `refusal`
 * event): a key, typing, a paste, or a table control in the pages, or a command such as Undo.
 * It shows for a few seconds, hides at the next document change, and never shows while the write-lock
 * notice shows. The editor announces each refusal through its own live region, so this
 * element is not a live region. Fill the default slot to render your own notice.
 *
 * @public
 */
export const DocxEditorRefusalNotice = defineComponent({
  name: 'DocxEditorRefusalNotice',
  inheritAttrs: false,
  props: {
    className: { type: String, default: undefined },
    style: { type: Object as PropType<CSSProperties>, default: undefined },
    t: { type: Function as PropType<TFunction>, default: undefined },
    children: {
      type: Function as PropType<DocxEditorRefusalNoticeProps['children']>,
      default: undefined,
    },
  },
  slots: Object as SlotsType<{
    /** Your own notice, in place of the packaged one. */
    default?: (context: DocxEditorRefusalNoticeContext) => VNode[];
  }>,
  setup(props, { attrs, slots }) {
    const editorRef = useDocxEditor();
    const locked = useEditorState(selectLocked);
    const { t: ambient } = useTranslation();
    // A fresh object per refusal, so the same reason twice restarts the timer.
    const shown = ref<{ refusal: EditorRefusalEvent } | null>(null);
    const dismiss = () => {
      shown.value = null;
    };
    useEditorEvent('refusal', (refusal) => {
      shown.value = { refusal };
    });
    useEditorEvent('change', dismiss);
    watch(shown, (value, _previous, onCleanup) => {
      const editor = editorRef.value;
      if (!value || !editor) return;
      // The editor's own window: a hidden opener throttles its timers.
      const win = editorHostWindow(editor);
      const timer = win.setTimeout(dismiss, REFUSAL_NOTICE_MS);
      onCleanup(() => win.clearTimeout(timer));
    });
    return () => {
      const value = shown.value;
      if (!value || locked.value) return null;
      const { refusal } = value;
      const t = props.t ?? ambient;
      const message = localizeDisabledReason(refusal.reason, t) ?? refusal.reason;
      const custom =
        slots.default ?? (typeof props.children === 'function' ? props.children : undefined);
      if (custom) return custom({ refusal, message, dismiss });
      return h(
        'div',
        mergeProps(attrs, {
          class: props.className ? `docx-refusal-notice ${props.className}` : 'docx-refusal-notice',
          'data-source': refusal.source,
          ...(props.style ? { style: props.style } : {}),
        }),
        message
      );
    };
  },
});
