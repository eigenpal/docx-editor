// The Delete cells dialog that Backspace opens over a block of selected cells.
//
// The dialog shows all four deletions: shift the cells left or up, or delete the rows or the
// columns that the block spans. The ones the engine cannot run on the selection are disabled,
// with the engine's reason under the options. OK runs the chosen deletion as one undo step and
// returns the focus to the document. Cancel and Escape change nothing.

import {
  defineComponent,
  onBeforeUnmount,
  ref,
  watch,
  type CSSProperties,
  type PropType,
} from 'vue';
import { useStableDocxId } from '../lib/stable-id';
import type { DeleteCellsOption, DeleteCellsSession } from '@docx-editor.dev/core/editor';
import { isComposingKeyEvent } from '@docx-editor.dev/core/editor';
import { localizeDisabledReason } from '@docx-editor.dev/i18n';
import type { DocxEditorChildren } from '../docx-editor-children';
import { useTranslation } from '../i18n';
import { NativeDialog } from './dialog-parts';

/** Props for `DocxEditor.DeleteCellsDialog`. @public */
export interface DocxEditorDeleteCellsDialogProps {
  /** The request from Backspace over selected cells. */
  session: DeleteCellsSession;
  className?: string;
  style?: CSSProperties;
  /** Replaces the default body and buttons. Call `session.apply` or `session.cancel`. */
  children?: DocxEditorChildren;
}

const LABELS = {
  shiftLeft: 'dialogs.deleteCells.shiftLeft',
  shiftUp: 'dialogs.deleteCells.shiftUp',
  deleteRows: 'dialogs.deleteCells.deleteRows',
  deleteColumns: 'dialogs.deleteCells.deleteColumns',
} as const satisfies Record<DeleteCellsOption, string>;
const ORDER = Object.keys(LABELS) as DeleteCellsOption[];

/** The Delete cells dialog, for a custom popup renderer or the default chrome. @public */
export const DocxEditorDeleteCellsDialog = defineComponent({
  name: 'DocxEditorDeleteCellsDialog',
  props: {
    session: { type: Object as PropType<DeleteCellsSession>, required: true },
    className: String,
    style: Object as PropType<CSSProperties>,
    children: Object as PropType<DocxEditorChildren>,
  },
  setup(props, { slots }) {
    const { t } = useTranslation();
    const choice = ref<DeleteCellsOption>(props.session.defaultOption);
    const closed = ref(props.session.signal.aborted);
    const refusal = ref<string | null>(null);
    const toDocument = { value: false };
    const name = useStableDocxId('delete-cells-option');
    const titleId = useStableDocxId('delete-cells-title');
    const errorId = useStableDocxId('delete-cells-error');
    const hintId = useStableDocxId('delete-cells-hint');
    const reasonOf = (option: DeleteCellsOption): string | null => {
      const session = props.session;
      const reason = session.options.includes(option) ? null : session.unavailable[option];
      return reason ? (localizeDisabledReason(reason, t) ?? reason) : null;
    };
    // One hint per distinct reason: the two shifts usually share theirs.
    const hints = () => [
      ...new Set(ORDER.flatMap((option) => (reasonOf(option) ? [reasonOf(option)!] : []))),
    ];
    watch(
      () => props.session,
      (session, previous, onCleanup) => {
        // A new session starts a fresh form: the choice of the last request does not carry over.
        if (previous) previous.cancel();
        choice.value = session.defaultOption;
        refusal.value = null;
        closed.value = session.signal.aborted;
        const abort = () => {
          closed.value = true;
        };
        session.signal.addEventListener('abort', abort, { once: true });
        onCleanup(() => session.signal.removeEventListener('abort', abort));
      },
      { immediate: true }
    );
    // An unmounted renderer must not leave the request open.
    onBeforeUnmount(() => props.session.cancel());
    const apply = () => {
      toDocument.value = true;
      const result = props.session.apply(choice.value);
      if (!result.ok) {
        toDocument.value = false;
        refusal.value = localizeDisabledReason(result.reason ?? null, t);
      }
    };
    const dismiss = () => props.session.cancel();
    return () =>
      closed.value ? null : (
        <NativeDialog
          kind="deleteCells"
          label={t('dialogs.deleteCells.title')}
          class={props.className}
          style={props.style}
          onClose={dismiss}
          dismissOutside={false}
          sessionSignal={props.session.signal}
          returnToDocument={toDocument}
          describedBy={refusal.value ? errorId : undefined}
          onKeydown={(event) => {
            if (event.key === 'Enter' && !isComposingKeyEvent(event) && !refusal.value) {
              event.preventDefault();
              apply();
            }
          }}
          content={() =>
            slots.default?.() ??
            props.children ?? (
              <>
                <div data-docx-part="header" class="docx-dialog__header">
                  <h2 id={titleId} data-docx-part="title" class="docx-dialog__title">
                    {t('dialogs.deleteCells.title')}
                  </h2>
                </div>
                <div data-docx-part="body" class="docx-dialog__body">
                  <fieldset
                    aria-labelledby={titleId}
                    class="docx-dialog__fieldset"
                    disabled={!!refusal.value}
                  >
                    {ORDER.map((option) => {
                      const reason = reasonOf(option);
                      return (
                        <label
                          key={option}
                          data-docx-part="field"
                          data-docx-field={option}
                          class="docx-dialog__checkbox-row"
                        >
                          <input
                            type="radio"
                            name={name}
                            value={option}
                            checked={choice.value === option}
                            disabled={!props.session.options.includes(option)}
                            aria-describedby={
                              reason ? `${hintId}-${hints().indexOf(reason)}` : undefined
                            }
                            onChange={() => {
                              choice.value = option;
                            }}
                          />
                          {t(LABELS[option])}
                        </label>
                      );
                    })}
                  </fieldset>
                  {hints().map((hint, index) => (
                    <p
                      key={hint}
                      id={`${hintId}-${index}`}
                      data-docx-part="hint"
                      class="docx-dialog__hint"
                    >
                      {hint}
                    </p>
                  ))}
                  {refusal.value ? (
                    <p id={errorId} role="alert" data-docx-part="error" class="docx-dialog__error">
                      {refusal.value}
                    </p>
                  ) : null}
                </div>
                <div data-docx-part="footer" class="docx-dialog__footer">
                  <button
                    type="button"
                    data-docx-part="cancel"
                    class="docx-dialog__button docx-dialog__cancel"
                    onClick={dismiss}
                  >
                    {t('common.cancel')}
                  </button>
                  <button
                    type="button"
                    data-docx-part="apply"
                    class="docx-dialog__button docx-dialog__button--primary"
                    disabled={!!refusal.value}
                    onClick={apply}
                  >
                    {t('dialogs.deleteCells.ok')}
                  </button>
                </div>
              </>
            )
          }
        />
      );
  },
});
