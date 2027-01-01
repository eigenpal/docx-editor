import {
  defineComponent,
  h,
  mergeProps,
  type CSSProperties,
  type PropType,
  type SlotsType,
  type VNode,
} from 'vue';
import type { EditorSnapshot, EditorWriteLock } from '@docx-editor.dev/core/contracts/editor';
import type { TFunction } from '@docx-editor.dev/i18n';
import type { DocxEditorChildren } from '../docx-editor-children';
import { useTranslation } from '../i18n';
import { useEditorState } from './useEditorState';
import { useDocxEditor } from './context';
import { guardToolbarMousedown } from './toolbar/ToolbarButton';

const selectWriteProtection = (snapshot: EditorSnapshot) =>
  snapshot.writeLock?.code === 'readOnly' ? (snapshot.writeProtection ?? null) : null;

const selectWriteLock = (snapshot: EditorSnapshot): EditorWriteLock | null =>
  snapshot.writeLock ?? null;

/**
 * What a custom write-lock notice receives.
 *
 * @public
 */
export interface DocxEditorWriteLockNoticeContext {
  /** Why edits are refused at the selection: a stable `code` and the engine's English reason. */
  readonly lock: EditorWriteLock;
  /** The packaged message for `lock.code`, already translated. */
  readonly message: string;
  /** The current file prompt or lock, when it takes precedence over selection-level notices. */
  readonly writeProtection?: EditorSnapshot['writeProtection'];
}

/** Props for `DocxEditorWriteLockNotice`. @public */
export interface DocxEditorWriteLockNoticeProps {
  className?: string;
  style?: CSSProperties;
  t?: TFunction;
  /**
   * Your own notice, in place of the packaged one. The default slot does the same and wins
   * over this prop. It renders only while edits are refused at the selection.
   */
  children?: (context: DocxEditorWriteLockNoticeContext) => DocxEditorChildren;
}

/**
 * The notice that says why the editor refuses edits at the selection
 * (`snapshot().writeLock`), without a hover. The editor announces each new lock through its
 * own live region, so this element is not a live region. Fill the default slot to render
 * your own notice from the same state. The default notice skips generated tables of contents.
 *
 * @public
 */
export const DocxEditorWriteLockNotice = defineComponent({
  name: 'DocxEditorWriteLockNotice',
  inheritAttrs: false,
  props: {
    className: { type: String, default: undefined },
    style: { type: Object as PropType<CSSProperties>, default: undefined },
    t: { type: Function as PropType<TFunction>, default: undefined },
    children: {
      type: Function as PropType<DocxEditorWriteLockNoticeProps['children']>,
      default: undefined,
    },
  },
  slots: Object as SlotsType<{
    /** Your own notice, in place of the packaged one. */
    default?: (context: DocxEditorWriteLockNoticeContext) => VNode[];
  }>,
  setup(props, { attrs, slots }) {
    const editorRef = useDocxEditor();
    const writeLock = useEditorState(selectWriteLock);
    const protection = useEditorState(selectWriteProtection);
    const { t: ambient } = useTranslation();
    return () => {
      const lock = writeLock.value;
      if (!lock || (lock.code === 'tableOfContents' && !slots.default && !props.children))
        return null;
      const t = props.t ?? ambient;
      const key = `writeLock.${lock.code}` as const;
      const translated = t(key);
      const file = protection.value;
      const message = file
        ? t(
            file.kind === 'recommended'
              ? 'writeProtection.recommendation'
              : 'writeProtection.readOnly'
          )
        : translated && translated !== key
          ? translated
          : lock.reason;
      const custom =
        slots.default ?? (typeof props.children === 'function' ? props.children : undefined);
      if (custom) return custom({ lock, message, writeProtection: file });
      const choose = (mode: 'viewing' | 'editing' | 'suggesting') => {
        const editor = editorRef.value;
        if (editor && editor.snapshot().writeProtection === file) editor.setEditingMode(mode);
      };
      return h(
        'div',
        mergeProps(attrs, {
          class: props.className
            ? `docx-write-lock-notice ${props.className}`
            : 'docx-write-lock-notice',
          'data-code': lock.code,
          'data-write-protection': file?.kind,
          ...(props.style ? { style: props.style } : {}),
        }),
        file?.kind === 'recommended'
          ? [
              message,
              h(
                'div',
                { class: 'docx-write-protection-actions', role: 'group', 'aria-label': message },
                [
                  h(
                    'button',
                    {
                      type: 'button',
                      onMousedown: guardToolbarMousedown,
                      onClick: () => choose('viewing'),
                    },
                    t('writeProtection.view')
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      onMousedown: guardToolbarMousedown,
                      onClick: () => choose(file.editMode),
                    },
                    t(
                      file.editMode === 'suggesting'
                        ? 'writeProtection.suggest'
                        : 'writeProtection.edit'
                    )
                  ),
                ]
              ),
            ]
          : message
      );
    };
  },
});
