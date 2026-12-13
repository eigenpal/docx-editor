import { useEffect, useState } from 'react';
import { useDocxEditor } from '@docx-editor.dev/react';
import { collaborationUpgradeActionOf } from '@docx-editor.dev/pro/collaboration';
import { DocxEditorCollaboration } from '@docx-editor.dev/pro/react';
import type { CollaborationFailure } from '@docx-editor.dev/core/collaboration';
import { failureMessage } from '../collaboration-hocuspocus/shared/failure-message';

// Install the browser warning only while the provider has unacknowledged edits.
export function usePendingEditWarning(unsyncedChanges: number) {
  const pending = unsyncedChanges > 0;
  useEffect(() => {
    if (!pending) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [pending]);
}

// Use the open editor. The server's last download can lack local edits.
export function useRoomCopy(className = 'collab-button') {
  const editor = useDocxEditor();
  const [copyState, setCopyState] = useState<'idle' | 'saving' | 'download' | 'failed'>('idle');
  const downloadCopy = async () => {
    if (!editor || copyState === 'saving') return;
    setCopyState('saving');
    try {
      const bytes = await editor.save();
      if (!bytes) throw new Error('No document');
      const link = document.createElement('a');
      const url = URL.createObjectURL(
        new Blob([bytes], {
          type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        })
      );
      link.download = 'Room copy.docx';
      link.href = url;
      try {
        link.click();
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      }
      setCopyState('download');
    } catch {
      setCopyState('failed');
    }
  };
  const saveCopy = (
    <button
      type="button"
      className={className}
      disabled={!editor || copyState === 'saving'}
      onClick={() => void downloadCopy()}
    >
      {copyState === 'saving' ? 'Preparing copy…' : 'Save a copy'}
    </button>
  );
  return { copyState, saveCopy };
}

/** Before a session exists, there is no editor or pending local work to preserve. */
export function RoomJoinError({
  failure,
  serverUrl,
  onRetry,
}: {
  failure: CollaborationFailure;
  serverUrl: string;
  onRetry: () => void;
}) {
  const message = failureMessage(failure, { serverUrl, serverCommand: 'npm run server' });
  const reload = collaborationUpgradeActionOf(failure.code) === 'reload';
  return (
    <section role="alert">
      <strong>{message.title}</strong>
      <p>{message.body}</p>
      {message.command && <pre>{message.command}</pre>}
      <p>
        <code>{failure.code}</code>
      </p>
      {message.documentation && (
        <a href={message.documentation.url}>{message.documentation.label}</a>
      )}
      {reload || message.retry ? (
        <button
          type="button"
          className="primary"
          onClick={reload ? () => location.reload() : onRetry}
        >
          {reload ? 'Reload tab' : 'Try again'}
        </button>
      ) : null}
    </section>
  );
}

/** Keep the editor mounted while the server updates or the user saves a copy. */
export function RoomStatus() {
  const { copyState, saveCopy } = useRoomCopy('docx-collaboration-status__action');
  return (
    <DocxEditorCollaboration.Status>
      {({ kind, message }) => (
        <>
          <span className="docx-collaboration-status__message">{message}</span>
          {[
            'reloadRequired',
            'upgradeRequired',
            'newRoomRequired',
            'outOfSync',
            'offline',
            'offlinePaused',
            'stalled',
          ].includes(kind) && (
            <>
              {saveCopy}
              {copyState === 'failed' && (
                <span role="alert">Could not save. Keep this tab open and try again.</span>
              )}
              {copyState === 'download' && <span>Check your downloads for Room copy.docx.</span>}
            </>
          )}
          {kind === 'reloadRequired' && (
            <button
              type="button"
              className="docx-collaboration-status__action"
              disabled={copyState === 'saving'}
              onClick={() => location.reload()}
            >
              Reload tab
            </button>
          )}
        </>
      )}
    </DocxEditorCollaboration.Status>
  );
}
