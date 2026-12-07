// The Delete cells dialog that Backspace opens over a block of selected cells.
//
// The dialog shows all four deletions: shift the cells left or up, or delete the rows or the
// columns that the block spans. The ones the engine cannot run on the selection are disabled,
// with the engine's reason under the options. OK runs the chosen deletion as one undo step and
// returns the focus to the document. Cancel and Escape change nothing.

import { useEffect, useId, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { DeleteCellsOption, DeleteCellsSession } from '@docx-editor.dev/core/editor';
import { isComposingKeyEvent } from '@docx-editor.dev/core/editor';
import { localizeDisabledReason } from '@docx-editor.dev/i18n';
import type { DocxEditorChildren } from '../docx-editor-children';
import { useTranslation } from '../i18n';
import { DialogFrame } from './dialog-parts';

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
export function DocxEditorDeleteCellsDialog(props: DocxEditorDeleteCellsDialogProps) {
  // A new session starts a fresh form: the choice of the last request does not carry over.
  return <DeleteCellsForm key={sessionKey(props.session)} {...props} />;
}

const keys = new WeakMap<DeleteCellsSession, number>();
let nextKey = 0;
function sessionKey(session: DeleteCellsSession): number {
  let key = keys.get(session);
  if (key === undefined) keys.set(session, (key = nextKey++));
  return key;
}

function DeleteCellsForm({
  session,
  className,
  style,
  children,
}: DocxEditorDeleteCellsDialogProps) {
  const { t } = useTranslation();
  const [choice, setChoice] = useState<DeleteCellsOption>(session.defaultOption);
  const [closed, setClosed] = useState(session.signal.aborted);
  const [refusal, setRefusal] = useState<string | null>(null);
  const toDocument = useRef(false);
  const name = useId();
  const titleId = useId();
  const errorId = useId();
  const hintId = useId();
  const reasonOf = (option: DeleteCellsOption): string | null => {
    const reason = session.options.includes(option) ? null : session.unavailable[option];
    return reason ? (localizeDisabledReason(reason, t) ?? reason) : null;
  };
  // One hint per distinct reason: the two shifts usually share theirs.
  const hints = [
    ...new Set(ORDER.flatMap((option) => (reasonOf(option) ? [reasonOf(option)!] : []))),
  ];
  const hintFor = (option: DeleteCellsOption): string | undefined => {
    const reason = reasonOf(option);
    return reason ? `${hintId}-${hints.indexOf(reason)}` : undefined;
  };
  useEffect(() => {
    const close = () => setClosed(true);
    session.signal.addEventListener('abort', close, { once: true });
    if (session.signal.aborted) close();
    return () => session.signal.removeEventListener('abort', close);
  }, [session]);
  // An unmounted renderer must not leave the request open.
  useEffect(() => () => session.cancel(), [session]);
  const apply = () => {
    toDocument.current = true;
    const result = session.apply(choice);
    if (!result.ok) {
      toDocument.current = false;
      setRefusal(localizeDisabledReason(result.reason ?? null, t));
    }
  };
  const dismiss = () => session.cancel();
  if (closed) return null;
  return (
    <DialogFrame
      kind="deleteCells"
      label={t('dialogs.deleteCells.title')}
      className={className}
      style={style}
      onClose={dismiss}
      dismissOutside={false}
      sessionSignal={session.signal}
      returnToDocument={toDocument}
      describedBy={refusal ? errorId : undefined}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !isComposingKeyEvent(event.nativeEvent) && !refusal) {
          event.preventDefault();
          apply();
        }
      }}
    >
      {children ?? (
        <>
          <div data-docx-part="header" className="docx-dialog__header">
            <h2 id={titleId} data-docx-part="title" className="docx-dialog__title">
              {t('dialogs.deleteCells.title')}
            </h2>
          </div>
          <div data-docx-part="body" className="docx-dialog__body">
            <fieldset
              aria-labelledby={titleId}
              className="docx-dialog__fieldset"
              disabled={!!refusal}
            >
              {ORDER.map((option) => (
                <label
                  key={option}
                  data-docx-part="field"
                  data-docx-field={option}
                  className="docx-dialog__checkbox-row"
                >
                  <input
                    type="radio"
                    name={name}
                    value={option}
                    checked={choice === option}
                    disabled={!session.options.includes(option)}
                    aria-describedby={hintFor(option)}
                    onChange={() => setChoice(option)}
                  />
                  {t(LABELS[option])}
                </label>
              ))}
            </fieldset>
            {hints.map((hint, index) => (
              <p
                key={hint}
                id={`${hintId}-${index}`}
                data-docx-part="hint"
                className="docx-dialog__hint"
              >
                {hint}
              </p>
            ))}
            {refusal ? (
              <p id={errorId} role="alert" data-docx-part="error" className="docx-dialog__error">
                {refusal}
              </p>
            ) : null}
          </div>
          <div data-docx-part="footer" className="docx-dialog__footer">
            <button
              type="button"
              data-docx-part="cancel"
              className="docx-dialog__button docx-dialog__cancel"
              onClick={dismiss}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              data-docx-part="apply"
              className="docx-dialog__button docx-dialog__button--primary"
              disabled={!!refusal}
              onClick={apply}
            >
              {t('dialogs.deleteCells.ok')}
            </button>
          </div>
        </>
      )}
    </DialogFrame>
  );
}
