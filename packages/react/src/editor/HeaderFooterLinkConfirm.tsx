// Confirmation before "Link to previous" in the header and footer options menu.
//
// Linking removes the section's own header or footer reference (w:headerReference /
// w:footerReference, CT_HdrFtrRef, ECMA-376 Part 1 §17.10.5 and §17.10.2), so the section
// shows the previous section's part and its own content is gone. The packaged chrome asks
// first. The `linkHeaderFooterToPrevious` command itself never asks: hosts and automation
// call it directly.

import { useId, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { localizeDisabledReason } from '@docx-editor.dev/i18n';
import { useTranslation } from '../i18n';
import { useDocxEditor } from './context';
import { DialogFrame } from './dialog-parts';

/** Ask before linking; Yes runs the command and returns to the header or footer. */
export function HeaderFooterLinkConfirm(props: {
  readonly position: 'header' | 'footer';
  readonly onClose: () => void;
}): ReactElement {
  const { position, onClose } = props;
  const { t } = useTranslation();
  const editor = useDocxEditor();
  const messageId = useId();
  const returnToDocument = useRef(false);
  // A refusal (for example after a collaborator's edit) keeps the dialog open with its reason.
  const [refusal, setRefusal] = useState<string | null>(null);
  const confirm = (): void => {
    const result = editor?.exec({ type: 'linkHeaderFooterToPrevious' });
    if (!result) return;
    if (!result.ok) {
      setRefusal(localizeDisabledReason(result.reason, t));
      return;
    }
    returnToDocument.current = true;
    onClose();
  };
  return (
    <DialogFrame
      kind="headerFooterLink"
      role="alertdialog"
      label={t('headerFooter.linkToPrevious')}
      describedBy={messageId}
      dismissOutside={false}
      returnToDocument={returnToDocument}
      onClose={onClose}
    >
      <header className="docx-dialog__header">
        <h2 className="docx-dialog__title">{t('headerFooter.linkToPrevious')}</h2>
      </header>
      <div className="docx-dialog__body">
        <p id={messageId} className="docx-dialog__message">
          {position === 'header'
            ? t('headerFooter.linkConfirmHeader')
            : t('headerFooter.linkConfirmFooter')}
        </p>
        <p className="docx-dialog__error" role="alert">
          {refusal ?? ''}
        </p>
      </div>
      <footer className="docx-dialog__footer">
        <button
          type="button"
          className="docx-dialog__button docx-dialog__button--primary"
          data-testid="docx-hf-link-confirm"
          onClick={confirm}
        >
          {t('headerFooter.linkConfirmYes')}
        </button>
        <button type="button" className="docx-dialog__button" onClick={onClose}>
          {t('headerFooter.linkConfirmNo')}
        </button>
      </footer>
    </DialogFrame>
  );
}
