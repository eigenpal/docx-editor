import { useCallback, useEffect, useState, type CSSProperties } from 'react';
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

/** Props for `DocxEditor.RefusalNotice`. @public */
export interface DocxEditorRefusalNoticeProps {
  /** Appended after the default notice classes. */
  className?: string;
  /** Inline presentation overrides for the notice element. */
  style?: CSSProperties;
  /** Translator override; defaults to the ambient locale context. */
  t?: TFunction;
  /**
   * Your own notice, in place of the packaged one. It renders while a refusal shows. It
   * replaces the whole element, so `className` and `style` do not apply. The function can
   * call hooks.
   *
   * ```tsx
   * <DocxEditor.RefusalNotice>
   *   {({ message, dismiss }) => <MyToast text={message} onClose={dismiss} />}
   * </DocxEditor.RefusalNotice>
   * ```
   */
  children?: (context: DocxEditorRefusalNoticeContext) => DocxEditorChildren;
}

/** Runs the host's function as a component of its own, so the function can call hooks. */
function CustomRefusalNotice({
  render,
  context,
}: {
  render: (context: DocxEditorRefusalNoticeContext) => DocxEditorChildren;
  context: DocxEditorRefusalNoticeContext;
}) {
  return <>{render(context)}</>;
}

/**
 * Refusal notice.
 *
 * Says why the editor refused the reader's last action (the `refusal` event): a key, typing,
 * a paste, or a table control in the pages, or a command such as Undo. It shows for a few seconds, and hides
 * at the next document change. It never shows while the write-lock notice shows: that notice
 * already says why edits stop at the selection. The editor announces each refusal through
 * its own live region, so this element is not a live region.
 *
 * @public
 */
export function DocxEditorRefusalNotice({
  className,
  style,
  t: tProp,
  children,
}: DocxEditorRefusalNoticeProps) {
  const editor = useDocxEditor();
  const locked = useEditorState(selectLocked);
  const { t: ambient } = useTranslation();
  const t = tProp ?? ambient;
  // A fresh object per refusal, so the same reason twice restarts the timer.
  const [shown, setShown] = useState<{ refusal: EditorRefusalEvent } | null>(null);
  const dismiss = useCallback(() => setShown(null), []);
  useEditorEvent('refusal', (refusal) => setShown({ refusal }));
  useEditorEvent('change', dismiss);
  useEffect(() => {
    if (!shown || !editor) return undefined;
    // The editor's own window: a hidden opener throttles its timers.
    const win = editorHostWindow(editor);
    const timer = win.setTimeout(dismiss, REFUSAL_NOTICE_MS);
    return () => win.clearTimeout(timer);
  }, [shown, editor, dismiss]);
  if (!shown || locked) return null;
  const { refusal } = shown;
  const message = localizeDisabledReason(refusal.reason, t) ?? refusal.reason;
  if (typeof children === 'function') {
    return <CustomRefusalNotice render={children} context={{ refusal, message, dismiss }} />;
  }
  return (
    <div
      className={className ? `docx-refusal-notice ${className}` : 'docx-refusal-notice'}
      data-source={refusal.source}
      {...(style ? { style } : {})}
    >
      {message}
    </div>
  );
}
