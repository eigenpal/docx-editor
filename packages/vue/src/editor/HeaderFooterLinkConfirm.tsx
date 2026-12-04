// Confirmation before "Link to previous" in the header and footer options menu.
//
// Linking removes the section's own header or footer reference (w:headerReference /
// w:footerReference, CT_HdrFtrRef, ECMA-376 Part 1 §17.10.5 and §17.10.2), so the section
// shows the previous section's part and its own content is gone. The packaged chrome asks
// first. The `linkHeaderFooterToPrevious` command itself never asks: hosts and automation
// call it directly.

import { defineComponent, getCurrentInstance, ref, type PropType } from 'vue';
import { localizeDisabledReason } from '@docx-editor.dev/i18n';
import { useTranslation } from '../i18n';
import { useDocxEditor } from './context';
import { NativeDialog } from './dialog-parts';

/** Ask before linking; Yes runs the command and returns to the header or footer. */
export const HeaderFooterLinkConfirm = defineComponent({
  name: 'HeaderFooterLinkConfirm',
  props: {
    position: { type: String as PropType<'header' | 'footer'>, required: true },
    onClose: { type: Function as PropType<() => void>, required: true },
  },
  setup(props) {
    const { t } = useTranslation();
    const editorRef = useDocxEditor();
    // Vue 3.3 has no `useId`; the instance uid is unique per mounted dialog.
    const messageId = `docx-hf-link-${getCurrentInstance()?.uid ?? 0}-message`;
    const returnToDocument = { value: false };
    // A refusal (for example after a collaborator's edit) keeps the dialog open with its reason.
    const refusal = ref<string | null>(null);
    const confirm = (): void => {
      const result = editorRef.value?.exec({ type: 'linkHeaderFooterToPrevious' });
      if (!result) return;
      if (!result.ok) {
        refusal.value = localizeDisabledReason(result.reason, t);
        return;
      }
      returnToDocument.value = true;
      props.onClose();
    };
    return () => (
      <NativeDialog
        kind="headerFooterLink"
        role="alertdialog"
        label={t('headerFooter.linkToPrevious')}
        describedBy={messageId}
        dismissOutside={false}
        returnToDocument={returnToDocument}
        onClose={props.onClose}
      >
        {{
          default: () => [
            <header class="docx-dialog__header">
              <h2 class="docx-dialog__title">{t('headerFooter.linkToPrevious')}</h2>
            </header>,
            <div class="docx-dialog__body">
              <p id={messageId} class="docx-dialog__message">
                {props.position === 'header'
                  ? t('headerFooter.linkConfirmHeader')
                  : t('headerFooter.linkConfirmFooter')}
              </p>
              <p class="docx-dialog__error" role="alert">
                {refusal.value ?? ''}
              </p>
            </div>,
            <footer class="docx-dialog__footer">
              <button
                type="button"
                class="docx-dialog__button docx-dialog__button--primary"
                data-testid="docx-hf-link-confirm"
                onClick={confirm}
              >
                {t('headerFooter.linkConfirmYes')}
              </button>
              <button type="button" class="docx-dialog__button" onClick={() => props.onClose()}>
                {t('headerFooter.linkConfirmNo')}
              </button>
            </footer>,
          ],
        }}
      </NativeDialog>
    );
  },
});
