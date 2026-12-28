/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Server-backed convenience wrapper: one owned Hocuspocus room over the
 * full-document collaboration replica.
 *
 * @packageDocumentation
 * @public
 */

import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { HocuspocusProvider } from '@hocuspocus/provider';
import {
  isCollaborationFailureCode,
  type CollaborationFailureCode,
  type CollaborationIdentity,
} from '@docx-editor.dev/core/collaboration';
import {
  createDocumentCollaboration,
  type DocumentCollaborationHandle,
} from './document-session.ts';
import { isRoomGenerationClose, roomGenerationMessage } from './room-generation.ts';
import { validateRoomId } from './room-id.ts';
import { CollaborationSchemaError } from './errors.ts';
import { withCollaborationFormatParameter } from './format-parameter.ts';
import { HOCUSPOCUS_PROVIDER_FOR_TESTS } from './hocuspocus-test-provider.ts';
import { drainIdOf, drainedMessage, isUpgradeCode, isUpgradeWait } from './room-upgrade.ts';
import type { CollaborationBootstrap } from './types.ts';

export { createCollaborationRoomId, validateRoomId } from './room-id.ts';

/**
 * How long a client waits before it asks a server again that answered with an upgrade wait.
 * The server keeps the socket open after such an answer, so the provider does not ask again
 * by itself.
 */
const UPGRADE_RETRY_MS = [500, 1000, 2000, 5000] as const;

/**
 * Hocuspocus ignores connect() until it finishes closing the previous socket.
 * A fixed delay can strand the provider with automatic reconnection disabled.
 * Wait for the real status transition and cancel the listener with the session.
 */
function retryAfterUpgradeWait(provider: OwnedHocuspocusProvider, attempt: number): () => void {
  const wait = UPGRADE_RETRY_MS[Math.min(attempt, UPGRADE_RETRY_MS.length - 1)]!;
  const onStatus = ({ status }: { status: string }) => {
    if (status !== 'disconnected') return;
    provider.off('status', onStatus);
    timer = setTimeout(() => void provider.connect?.(), 0);
  };
  let timer = setTimeout(() => {
    if (provider.configuration?.websocketProvider?.status === 'disconnected') {
      void provider.connect?.();
      return;
    }
    provider.on('status', onStatus);
    provider.disconnect?.();
  }, wait);
  return () => {
    clearTimeout(timer);
    provider.off('status', onStatus);
  };
}

/** Retry a stalled drain on a fresh socket. Time alone never authorizes editing. */
const UPGRADE_HOLD_MS = 60_000;

/** Wait this long for the server's initial sync before the join gives up. */
const DEFAULT_SYNCED_TIMEOUT_MS = 30_000;

/** Options for the owned Hocuspocus collaboration convenience wrapper. @public */
export interface CreateHocuspocusCollaborationOptions {
  /** Hocuspocus server WebSocket URL, for example `wss://collab.example.test`. */
  readonly url: string;
  /** Room name on the server, also the document id. Make one with `createCollaborationRoomId`. */
  readonly roomId: string;
  /**
   * Authentication token the provider sends in its auth handshake. The server queues all
   * traffic until that message arrives, so the provider always sends one; omit this and it
   * sends an empty token. Pass a callback and the provider re-evaluates it on every
   * reconnect, which is how expiring JWTs renew.
   */
  readonly token?: string | (() => string | Promise<string>);
  /** The local participant. Recorded as the author of this replica's changes. */
  readonly identity: CollaborationIdentity;
  /** Whether to seed the room, join it, or let the peers decide. */
  readonly bootstrap: CollaborationBootstrap;
  /**
   * Bound on the wait for the server's initial sync in the `join` and `create-or-join`
   * flows. Default 30000 ms. On expiry the factory destroys everything it owns and
   * rejects with the failure code `initialization-timeout`.
   */
  readonly syncedTimeoutMs?: number;
  /**
   * Admit local edits while the transport is `disconnected`. Buffered updates merge on
   * reconnect. On by default; pass `false` to pause editing while disconnected. See
   * {@link CreateDocumentCollaborationOptions.offlineEditing}.
   */
  readonly offlineEditing?: boolean;
}

/** Owned Hocuspocus provider and provider-neutral collaboration resources. @public */
export interface HocuspocusCollaborationRoom extends DocumentCollaborationHandle {
  /** The room's Yjs document. `destroy()` destroys it. */
  readonly ydoc: Y.Doc;
  /** The connected provider. `destroy()` destroys it. */
  readonly provider: HocuspocusProvider;
}

/** The provider surface this factory owns. Kept minimal so tests can inject a fake. */
interface OwnedHocuspocusProvider {
  readonly isSynced: boolean;
  readonly configuration?: { readonly websocketProvider?: { readonly status: string } };
  on(event: string, fn: (...args: never[]) => void): unknown;
  off(event: string, fn: (...args: never[]) => void): unknown;
  /** Send a stateless message; on `open` it arrives before the provider's first sync. */
  sendStateless?(payload: string): void;
  /** Whether the server has not acknowledged every local update yet. */
  readonly hasUnsyncedChanges?: boolean;
  /** Close the socket. The provider opens no new one until `connect`. */
  disconnect?(): void;
  /** Open a socket, which sends the generation and the token and starts the sync. */
  connect?(): unknown;
  destroy(): void;
}

interface HocuspocusProviderInit {
  readonly url: string;
  readonly name: string;
  readonly document: Y.Doc;
  readonly awareness: Awareness;
  readonly token?: string | (() => string | Promise<string>);
}

type HocuspocusProviderFactory = (init: HocuspocusProviderInit) => OwnedHocuspocusProvider;

const defaultProviderFactory: HocuspocusProviderFactory = (init) =>
  // The provider connects on construction and performs the mandatory auth handshake
  // itself. Never hand-roll the websocket protocol: the server queues every message
  // until an Auth message arrives.
  new HocuspocusProvider({
    url: init.url,
    name: init.name,
    document: init.document,
    awareness: init.awareness,
    // The provider accepts `string | (() => string) | (() => Promise<string>)` and awaits
    // callback results, so a callback typed to return either shape is passed verbatim.
    ...(init.token !== undefined ? { token: init.token as string | (() => Promise<string>) } : {}),
  });

/**
 * Resolve when the provider reports its initial sync, or reject after `timeoutMs`.
 *
 * A joiner that never syncs would otherwise wait forever on a room the server does not
 * hold. The same bounded-wait rule the bootstrap paths already use applies here, with the
 * same failure code. A server that rejects the auth token never syncs either, so
 * `authenticationFailed` rejects immediately. Preserve known collaboration failure codes
 * so a version refusal cannot be mistaken for an expired credential. Other reasons keep
 * `initialization-aborted` and diagnostic detail instead of burning the whole timeout.
 */
function waitForSynced(
  provider: OwnedHocuspocusProvider,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    // The bootstrap `signal` covers the whole join, the server's load of the room included.
    if (signal?.aborted) {
      reject(new CollaborationSchemaError('initialization-aborted'));
      return;
    }
    if (provider.isSynced) {
      resolve();
      return;
    }
    let retry: (() => void) | null = null;
    let attempts = 0;
    const cleanup = (): void => {
      clearTimeout(timer);
      retry?.();
      provider.off('synced', onSynced);
      provider.off('authenticationFailed', onAuthenticationFailed);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = (): void => {
      cleanup();
      reject(new CollaborationSchemaError('initialization-aborted'));
    };
    const onSynced = (): void => {
      cleanup();
      resolve();
    };
    // The deployment has not reached the room's server yet. The provider tries again, so the
    // join waits for it, and reports this code when the wait ends first.
    let upgradeWait: CollaborationFailureCode | null = null;
    const onAuthenticationFailed = (event: { readonly reason: string }): void => {
      if (isUpgradeCode(event.reason) && isUpgradeWait(event.reason)) {
        upgradeWait = event.reason;
        retry?.();
        retry = retryAfterUpgradeWait(provider, attempts);
        attempts += 1;
        return;
      }
      cleanup();
      reject(
        new CollaborationSchemaError(
          isCollaborationFailureCode(event.reason) ? event.reason : 'initialization-aborted',
          `authentication failed: ${event.reason}`
        )
      );
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new CollaborationSchemaError(upgradeWait ?? 'initialization-timeout'));
    }, timeoutMs);
    provider.on('synced', onSynced);
    provider.on('authenticationFailed', onAuthenticationFailed);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

type TransportEventName = 'status' | 'authenticationFailed' | 'close' | 'stateless' | 'synced';
type TransportListeners = { readonly [Name in TransportEventName]: (event: never) => void };

interface RecordedTransportEvents {
  /** Stop recording, and pass each recorded event, in order, to its listener. */
  replay(listeners: TransportListeners): void;
  /** Stop recording and drop the events. */
  stop(): void;
}

/** Record the provider's transport events until the session can take them. */
function recordTransportEvents(provider: OwnedHocuspocusProvider): RecordedTransportEvents {
  const recorded: { readonly name: TransportEventName; readonly event: unknown }[] = [];
  const names: readonly TransportEventName[] = [
    'status',
    'authenticationFailed',
    'close',
    'stateless',
    'synced',
  ];
  const recorders = names.map((name) => {
    const record = (event: unknown): void => {
      recorded.push({ name, event });
    };
    provider.on(name, record);
    return () => provider.off(name, record);
  });
  const stop = (): void => {
    for (const off of recorders) off();
  };
  return {
    replay(listeners) {
      stop();
      for (const { name, event } of recorded.splice(0)) {
        (listeners[name] as (event: unknown) => void)(event);
      }
    },
    stop() {
      stop();
      recorded.length = 0;
    },
  };
}

/** Create one owned Hocuspocus room and provider-neutral collaboration session. @public */
export async function createHocuspocusCollaboration(
  options: CreateHocuspocusCollaborationOptions
): Promise<HocuspocusCollaborationRoom> {
  const roomId = validateRoomId(options.roomId);
  const providerFactory =
    (options as { readonly [HOCUSPOCUS_PROVIDER_FOR_TESTS]?: HocuspocusProviderFactory })[
      HOCUSPOCUS_PROVIDER_FOR_TESTS
    ] ?? defaultProviderFactory;
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  // Every connection first names the room generation this replica holds, so a server that
  // compacted the room refuses it before any of its state merges (`room-generation.ts`).
  // The provider emits `open` before it sends its token and starts the sync.
  const connectProvider = (): OwnedHocuspocusProvider => {
    const created = providerFactory({
      // The server can refuse a client of another format in `onAuthenticate`, before any sync.
      url: withCollaborationFormatParameter(options.url, globalThis.crypto.randomUUID()),
      name: roomId,
      document: ydoc,
      awareness,
      ...(options.token !== undefined ? { token: options.token } : {}),
    });
    created.on('open', () => created.sendStateless?.(roomGenerationMessage(ydoc)));
    return created;
  };
  let provider: OwnedHocuspocusProvider | null = null;
  let handle: DocumentCollaborationHandle | null = null;
  let early: RecordedTransportEvents | null = null;
  try {
    // Every bootstrap reads the server's state first. 'join' and 'create-or-join' need it, and
    // 'create' needs it too: seeding before the sync could not see a room that already holds
    // a document, and merging a second seed into it doubled every paragraph. Synced first,
    // 'create' refuses such a room with `already-initialized`. The seed is one transaction,
    // so peers never receive half of it.
    // A join aborted before it starts opens no connection at all.
    if (options.bootstrap.kind !== 'create' && options.bootstrap.signal?.aborted) {
      throw new CollaborationSchemaError('initialization-aborted');
    }
    provider = connectProvider();
    // The sync and the factory take several tasks (`nextBootstrapTask`). Transport events in
    // that time are kept and replayed to the session below, so a disconnect, a refused token,
    // or a room-generation close is not lost.
    early = recordTransportEvents(provider);
    await waitForSynced(
      provider,
      options.syncedTimeoutMs ?? DEFAULT_SYNCED_TIMEOUT_MS,
      options.bootstrap.kind === 'create' ? undefined : options.bootstrap.signal
    );
    // The server's synced state is the whole room, so there is nothing left to probe for: an
    // uninitialized room after the sync is empty. The election still runs, for two clients
    // that race to seed it.
    const bootstrap =
      options.bootstrap.kind === 'create-or-join' && options.bootstrap.probeTimeoutMs === undefined
        ? { ...options.bootstrap, probeTimeoutMs: 0 }
        : options.bootstrap;
    handle = await createDocumentCollaboration({
      ydoc,
      awareness,
      documentId: roomId,
      identity: options.identity,
      bootstrap,
      offlineEditing: options.offlineEditing,
    });
  } catch (error) {
    early?.stop();
    handle?.destroy();
    provider?.destroy();
    awareness.destroy();
    ydoc.destroy();
    throw error;
  }
  const connectedProvider = provider;
  const connectedHandle = handle;

  const session = connectedHandle.session;
  // A room upgrade is under way: the server asked for a drain, or a server refused this
  // client until the deployment completes. The session admits no edit meanwhile, because the
  // next server can be of a later format, which cannot merge an edit made now. The hold ends
  // when a server syncs this replica again.
  let upgradeHold: CollaborationFailureCode | null = null;
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let cancelRetry: (() => void) | null = null;
  let retries = 0;
  let connected = true;
  let drainedSocket = false;
  let pendingAnswer: (() => void) | null = null;
  const cancelAnswer = (): void => {
    if (pendingAnswer) connectedProvider.off('unsyncedChanges', pendingAnswer);
    pendingAnswer = null;
  };
  const clearUpgrade = (): void => {
    if (holdTimer !== null) clearTimeout(holdTimer);
    holdTimer = null;
    cancelRetry?.();
    cancelRetry = null;
    retries = 0;
    cancelAnswer();
    drainedSocket = false;
    upgradeHold = null;
  };
  const releaseHold = (): void => {
    if (upgradeHold === null) return;
    clearUpgrade();
    session.setTransportStatus('ready');
  };
  const holdForUpgrade = (code: CollaborationFailureCode, expires: boolean): void => {
    upgradeHold = code;
    session.setTransportStatus('disconnected', code, 'room upgrade in progress');
    if (holdTimer !== null) clearTimeout(holdTimer);
    holdTimer = expires
      ? setTimeout(() => {
          cancelRetry?.();
          cancelRetry = retryAfterUpgradeWait(connectedProvider, 0);
        }, UPGRADE_HOLD_MS)
      : null;
  };
  let recoveryProbe = false;
  const forgetSocket = (): void => {
    connected = false;
    recoveryProbe = false;
    drainedSocket = false;
    cancelAnswer();
  };
  const onStatus = (event: { readonly status: string }): void => {
    if (event.status === 'connected') connected = true;
    else forgetSocket();
    // The socket is open, but no server accepted this replica yet. `synced` ends the hold.
    if (upgradeHold !== null) return;
    session.setTransportStatus(
      connected ? 'ready' : 'disconnected',
      connected ? undefined : 'transport-disconnected',
      connected ? undefined : 'websocket disconnected'
    );
  };
  const confirmRecovery = () => {
    recoveryProbe = false;
    connectedProvider.sendStateless?.('docx-replica-synced');
  };
  const onSynced = (): void => {
    if (!connected || !connectedProvider.isSynced) return;
    if (recoveryProbe) confirmRecovery();
    pendingAnswer?.();
    // An acknowledgement on the draining socket can also emit synced.
    if (!drainedSocket && upgradeHold !== null) releaseHold();
  };
  // The server stops soon. Stop editing, and answer when the server holds every local edit,
  // so the room that the next server loads lacks none of them.
  const onStateless = (event: { readonly payload: string }): void => {
    if (!connected) return;
    // A replacement server in the original format waits for returning replicas
    // to exchange their changes before it starts a drain.
    if (event.payload === 'docx-replica-probe') {
      if (connectedProvider.isSynced) confirmRecovery();
      else recoveryProbe = true;
      return;
    }
    const drainId = drainIdOf(event.payload);
    if (drainId === null) return;
    clearUpgrade();
    drainedSocket = true;
    holdForUpgrade('room-upgrade-pending', true);
    const answer = (): void => {
      // A handshake alone does not confirm delivery. An unknown count must time out.
      if (
        pendingAnswer !== answer ||
        !connectedProvider.isSynced ||
        connectedProvider.hasUnsyncedChanges !== false
      )
        return;
      cancelAnswer();
      connectedProvider.sendStateless?.(drainedMessage(drainId));
    };
    pendingAnswer = answer;
    connectedProvider.on('unsyncedChanges', answer);
    answer();
  };
  connectedProvider.on('stateless', onStateless);
  connectedProvider.on('synced', onSynced);
  connectedProvider.on('status', onStatus);
  // A token the server later rejects (an expired JWT on reconnect) stops replication for
  // good: surface it as a terminal session error rather than a silent stall.
  const onAuthenticationFailed = (event: { readonly reason: string }): void => {
    // The deployment has not reached this server yet. The provider tries again.
    if (isUpgradeCode(event.reason) && isUpgradeWait(event.reason)) {
      holdForUpgrade(event.reason, false);
      cancelRetry?.();
      cancelRetry = retryAfterUpgradeWait(connectedProvider, retries);
      retries += 1;
      return;
    }
    clearUpgrade();
    // The server's reason travels as the detail, as it does on the join path, so a host can
    // tell a retired room from an expired credential.
    session.setTransportStatus(
      'error',
      isCollaborationFailureCode(event.reason) ? event.reason : 'authentication-failed',
      `authentication failed: ${event.reason}`
    );
  };
  connectedProvider.on('authenticationFailed', onAuthenticationFailed);
  // The server compacted the room into a new generation while this replica was away. Every
  // reconnect would be refused the same way, so the provider stops, and the session reports
  // it: the document stays as it is, and a rejoin continues in the new generation.
  let generationChanged = false;
  const onClose = (event: {
    readonly event?: { readonly code?: number; readonly reason?: string };
  }) => {
    forgetSocket();
    if (generationChanged || !event.event) return;
    if (event.event.code === 4410 && event.event.reason === 'room-upgrade-pending') {
      holdForUpgrade('room-upgrade-pending', true);
      return;
    }
    if (!isRoomGenerationClose(event.event)) return;
    clearUpgrade();
    generationChanged = true;
    session.setTransportStatus('error', 'room-generation-changed');
    connectedProvider.destroy();
  };
  connectedProvider.on('close', onClose);
  early?.replay({
    status: onStatus,
    authenticationFailed: onAuthenticationFailed,
    close: onClose,
    stateless: onStateless,
    // A successful retry ends any earlier wait recorded during bootstrap.
    synced: onSynced,
  });

  let destroyed = false;
  return Object.freeze({
    get document() {
      return connectedHandle.document;
    },
    session,
    ydoc,
    provider: connectedProvider as HocuspocusProvider,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      connectedProvider.off('status', onStatus);
      connectedProvider.off('authenticationFailed', onAuthenticationFailed);
      connectedProvider.off('close', onClose);
      connectedProvider.off('stateless', onStateless);
      connectedProvider.off('synced', onSynced);
      clearUpgrade();
      connectedHandle.destroy();
      if (!generationChanged) connectedProvider.destroy();
      awareness.destroy();
      ydoc.destroy();
    },
  });
}
