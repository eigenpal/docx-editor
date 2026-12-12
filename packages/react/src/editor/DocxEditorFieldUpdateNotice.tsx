// The bar that shows when the open document asks for a field update: `w:updateFields` in the
// settings (ECMA-376 Part 1, §17.15.1.90), or `w:dirty` on a REF-family or TOC field
// (§17.16.18, §17.16.19, §17.16.5.68). The editor never updates fields on open. The reader
// chooses Update fields, which runs `updateFields` for the document as one undo step, or
// Dismiss.

import { useCallback, useState } from 'react';
import type { CSSProperties } from 'react';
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

/**
 * Field update notice.
 *
 * Shown when the document asks for its fields to be updated when it opens. The editor does
 * not update them by itself. Update fields rebuilds every table of contents in the body and
 * updates every REF, NOTEREF, and PAGEREF field, as one undo step. Fields that the editor
 * cannot compute keep their saved results.
 *
 * @public
 */
export function DocxEditorFieldUpdateNotice(props: DocxEditorFieldUpdateNoticeProps) {
  const editor = useDocxEditor();
  // The loaded document that asks, or null. A new document is a new value, so Dismiss holds
  // for one document only and another document that asks shows the bar again.
  const asking = useEditorState(
    useCallback(
      (snapshot: EditorSnapshot) =>
        selectRequested(snapshot) ? (editor?.getDocumentHandle().loadId ?? '') : null,
      [editor]
    )
  );
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);
  if (asking === null || dismissedFor === asking) return null;
  return <FieldUpdateBar {...props} onDismiss={() => setDismissedFor(asking)} />;
}

/**
 * The visible bar. A component of its own, so the command state, which plans the update,
 * is read only while the bar shows.
 */
function FieldUpdateBar({
  className,
  style,
  t: tProp,
  onDismiss,
}: DocxEditorFieldUpdateNoticeProps & { onDismiss: () => void }) {
  const editor = useDocxEditor();
  const { isEnabled, disabledReason } = useEditorCommand(UPDATE_ALL);
  const { t: ambient } = useTranslation();
  const t = tProp ?? ambient;
  return (
    <div
      className={
        className
          ? `docx-notice-bar docx-field-update-notice ${className}`
          : 'docx-notice-bar docx-field-update-notice'
      }
      role="status"
      aria-label={t('fieldUpdate.ariaLabel')}
      {...(style ? { style } : {})}
    >
      <span className="docx-font-notice__text">{t('fieldUpdate.message')}</span>
      <button
        type="button"
        className="docx-font-notice__dismiss"
        disabled={!isEnabled}
        {...(disabledReason ? { title: disabledReason } : {})}
        // A press on chrome must not take the caret from the page.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => editor?.exec(UPDATE_ALL)}
      >
        {t('fieldUpdate.update')}
      </button>
      <button
        type="button"
        className="docx-font-notice__dismiss"
        onMouseDown={(event) => event.preventDefault()}
        onClick={onDismiss}
      >
        {t('fieldUpdate.dismiss')}
      </button>
    </div>
  );
}
