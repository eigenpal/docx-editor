import type { CSSProperties } from 'react';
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

/** Props for `DocxEditor.WriteLockNotice`. @public */
export interface DocxEditorWriteLockNoticeProps {
  /** Appended after the default notice classes. */
  className?: string;
  /** Inline presentation overrides for the notice element. */
  style?: CSSProperties;
  /** Translator override; defaults to the ambient locale context. */
  t?: TFunction;
  /**
   * Your own notice, in place of the packaged one. It renders only while edits are refused
   * at the selection. It replaces the whole element, so `className` and `style` do not
   * apply. The function can call hooks.
   *
   * ```tsx
   * <DocxEditor.WriteLockNotice>
   *   {({ lock, message }) => <MyStatus code={lock.code} text={message} />}
   * </DocxEditor.WriteLockNotice>
   * ```
   */
  children?: (context: DocxEditorWriteLockNoticeContext) => DocxEditorChildren;
}

/** Runs the host's function as a component of its own, so the function can call hooks. */
function CustomWriteLockNotice({
  render,
  context,
}: {
  render: (context: DocxEditorWriteLockNoticeContext) => DocxEditorChildren;
  context: DocxEditorWriteLockNoticeContext;
}) {
  return <>{render(context)}</>;
}

/**
 * Write-lock notice.
 *
 * Shown while the editor refuses edits at the selection (`snapshot().writeLock`): the viewing
 * mode, a read-only host, a refresh or preview in progress, document protection, or a locked
 * or data-bound content control. The default notice skips generated tables of contents.
 * The editor announces each new lock through its own live region, so this element is not
 * a live region.
 *
 * @public
 */
export function DocxEditorWriteLockNotice({
  className,
  style,
  t: tProp,
  children,
}: DocxEditorWriteLockNoticeProps) {
  const editor = useDocxEditor();
  const lock = useEditorState(selectWriteLock);
  const file = useEditorState(selectWriteProtection);
  const { t: ambient } = useTranslation();
  const t = tProp ?? ambient;
  if (!lock || (lock.code === 'tableOfContents' && !children)) return null;
  const key = `writeLock.${lock.code}` as const;
  const translated = t(key);
  const message = file
    ? t(file.kind === 'recommended' ? 'writeProtection.recommendation' : 'writeProtection.readOnly')
    : translated && translated !== key
      ? translated
      : lock.reason;
  if (typeof children === 'function') {
    return (
      <CustomWriteLockNotice render={children} context={{ lock, message, writeProtection: file }} />
    );
  }
  const choose = (mode: 'viewing' | 'editing' | 'suggesting') => {
    if (editor && editor.snapshot().writeProtection === file) editor.setEditingMode(mode);
  };
  return (
    <div
      data-write-protection={file?.kind}
      className={className ? `docx-write-lock-notice ${className}` : 'docx-write-lock-notice'}
      data-code={lock.code}
      {...(style ? { style } : {})}
    >
      {message}
      {file?.kind === 'recommended' && (
        <div className="docx-write-protection-actions" role="group" aria-label={message}>
          <button
            type="button"
            onMouseDown={guardToolbarMousedown}
            onClick={() => choose('viewing')}
          >
            {t('writeProtection.view')}
          </button>
          <button
            type="button"
            onMouseDown={guardToolbarMousedown}
            onClick={() => choose(file.editMode)}
          >
            {t(file.editMode === 'suggesting' ? 'writeProtection.suggest' : 'writeProtection.edit')}
          </button>
        </div>
      )}
    </div>
  );
}
