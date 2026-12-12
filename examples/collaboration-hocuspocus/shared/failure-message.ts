import { exampleText as t } from '../../shared/example-text';
import type { CollaborationFailure } from '@docx-editor.dev/core/collaboration';

export interface DemoFailureMessage {
  readonly title: string;
  readonly body: string;
  readonly command?: string;
  readonly documentation?: { readonly url: string; readonly label: string };
  /** Offer to connect again: the failure can pass on its own, such as a server that starts. */
  readonly retry?: boolean;
}

// An older server might report only that the formats differ. Preserve the
// original editor on these failures, even when the older side is unknown.
export function versionMismatch(code: string | undefined) {
  return (
    code === 'collaboration-client-outdated' ||
    code === 'collaboration-format-mismatch' ||
    code === 'protocol-version-mismatch' ||
    code === 'schema-version-mismatch'
  );
}

export function serverAddress(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === 'ws:' || url.protocol === 'wss:') return url.origin;
  } catch {
    // Do not display raw malformed connection strings.
  }
  return 'the configured room server';
}

/** English copy for this demo's recovery screen, shared with its admission tests. */
export function failureMessage(
  failure: CollaborationFailure,
  connection: { readonly serverUrl: string; readonly serverCommand: string }
): DemoFailureMessage {
  if (failure.code === 'collaboration-client-outdated') {
    return {
      title: 'This tab uses an older collaboration version than the room',
      body: 'Save a copy of any unsent changes. Reload to update this tab and rejoin the same room.',
    };
  }
  if (failure.code === 'collaboration-server-outdated')
    return {
      title: 'The room server uses an older collaboration version than this tab',
      body: 'Wait for the server update, then try again. You do not need to refresh this tab.',
      retry: true,
    };
  if (failure.code === 'room-upgrade-pending') {
    return {
      title: 'The room is updating',
      body: 'The update is taking longer than expected. Try connecting again.',
      retry: true,
    };
  }
  if (
    failure.code === 'collaboration-format-mismatch' ||
    failure.code === 'protocol-version-mismatch' ||
    failure.code === 'schema-version-mismatch'
  ) {
    return {
      title: t('collaborationDemo.serverRecovery.versionTitle'),
      body: t('collaborationDemo.serverRecovery.versionBody'),
      documentation: {
        url: 'https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions',
        label: t('collaborationDemo.serverRecovery.upgradeGuide'),
      },
    };
  }
  if (failure.code === 'saved-room-unavailable' || failure.code === 'invalid-saved-room') {
    return {
      title: t('collaborationDemo.serverRecovery.savedRoomTitle'),
      body: t('collaborationDemo.serverRecovery.savedRoomBody'),
    };
  }
  if (failure.code === 'initialization-timeout') {
    return {
      title: t('collaborationDemo.serverRecovery.timeoutTitle'),
      body: t('collaborationDemo.serverRecovery.timeoutBody', {
        serverUrl: serverAddress(connection.serverUrl),
      }),
      command: connection.serverCommand,
      retry: true,
    };
  }
  // The server refuses a room it does not know with the demo reason `unknown-room`, which is
  // not a library failure code, so it arrives only in the detail: as `initialization-aborted`
  // on a first join, and as `authentication-failed` when a joined tab reconnects to a room
  // that was retired meanwhile.
  if (
    (failure.code === 'initialization-aborted' || failure.code === 'authentication-failed') &&
    failure.detail?.endsWith('unknown-room')
  ) {
    return {
      title: t('collaborationDemo.serverRecovery.unknownRoomTitle'),
      body: t('collaborationDemo.serverRecovery.unknownRoomBody'),
    };
  }
  if (failure.code === 'initialization-aborted' || failure.code === 'authentication-failed') {
    return {
      title: t('collaborationDemo.connectFailed'),
      body: t('collaborationDemo.serverRecovery.tokenBody'),
    };
  }
  return {
    title: t('collaborationDemo.connectFailed'),
    body: t('collaborationDemo.serverRecovery.generalBody'),
  };
}
