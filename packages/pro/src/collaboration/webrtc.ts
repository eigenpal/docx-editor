/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Peer-to-peer convenience wrapper: one owned `y-webrtc` room over the
 * full-document collaboration replica.
 *
 * @packageDocumentation
 * @public
 */

import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { WebrtcProvider } from 'y-webrtc';
import { trackUnsyncedChanges } from './webrtc-unsynced.ts';
import type { CollaborationIdentity } from '@docx-editor.dev/core/collaboration';
import {
  createDocumentCollaboration,
  type DocumentCollaborationHandle,
} from './document-session.ts';
import { installChunkedFraming, type ChunkablePeer } from './webrtc-chunking.ts';
import { createLinkHealth, linkHealthStatus, type LinkHealth } from './webrtc-link-health.ts';
import { validateRoomId } from './room-id.ts';
import { installSignalingScope } from './webrtc-signaling-scope.ts';
import type { CollaborationBootstrap } from './types.ts';

/**
 * Public demo signaling endpoints. Use these endpoints for demos only.
 *
 * The host is a shared, unauthenticated public service. It receives every room id and,
 * without a `password`, every signaling message in plaintext. `createWebrtcCollaboration`
 * never selects it for you: pass it as `signaling` to opt in. Production deployments pass
 * their own `signaling` URLs and TURN servers. WebRTC peers cannot connect across many
 * networks without TURN.
 * @public
 */
export const DEMO_SIGNALING_ENDPOINTS = Object.freeze(['wss://turn.0docker.com/ws']);

/**
 * Refuse a room without explicit signaling endpoints.
 *
 * A default would send room ids and signaling traffic to a host the integrator never chose,
 * so a missing option fails before any connection opens. An empty list is explicit: it opens
 * no signaling connection, and only tabs of the same browser find each other. Each entry
 * must be a `ws://` or `wss://` URL, so a typo fails here and not inside the socket.
 *
 * @internal
 */
export function requireSignaling(signaling: readonly string[] | undefined): readonly string[] {
  if (!Array.isArray(signaling)) {
    throw new TypeError(
      'WebRTC collaboration requires `signaling`, an array of signaling server URLs. ' +
        'Pass your own URLs in production. For demos, pass ' +
        "`signaling: DEMO_SIGNALING_ENDPOINTS` from '@docx-editor.dev/pro/collaboration/webrtc'. " +
        'To connect only tabs of the same browser, pass `signaling: []`.'
    );
  }
  signaling.forEach((url: unknown, index) => {
    // The index, not the value: a signaling URL can carry an access token.
    if (!isSignalingUrl(url)) {
      throw new TypeError(
        `WebRTC collaboration needs signaling[${index}] to be a ws:// or wss:// URL without a #fragment.`
      );
    }
  });
  return signaling;
}

const isSignalingUrl = (url: unknown): boolean => {
  if (typeof url !== 'string') return false;
  try {
    // `new WebSocket` also refuses a fragment, even an empty one. Checked here, it fails before
    // an earlier entry in the list opens its socket.
    const { protocol } = new URL(url);
    return (protocol === 'ws:' || protocol === 'wss:') && !url.includes('#');
  } catch {
    return false;
  }
};

/** Options for the owned WebRTC collaboration convenience wrapper. @public */
export interface CreateWebrtcCollaborationOptions {
  /** The room to join: a `createCollaborationRoomId` value every participant shares. */
  readonly roomId: string;
  /** Who this participant is, as peers see them. */
  readonly identity: CollaborationIdentity;
  /** Create the room from a document, or join one that peers already hold. */
  readonly bootstrap: CollaborationBootstrap;
  /**
   * Admit local edits while the transport is `disconnected`. Buffered updates merge on
   * reconnect. On by default; pass `false` to pause editing while disconnected. See
   * {@link CreateDocumentCollaborationOptions.offlineEditing}.
   */
  readonly offlineEditing?: boolean;
  /**
   * Signaling server URLs that introduce peers to each other. There is no default. Pass your
   * own URLs in production, {@link DEMO_SIGNALING_ENDPOINTS} for demos, or `[]` to connect
   * only tabs of the same browser. A call without this value rejects with a `TypeError`
   * before any connection opens.
   */
  readonly signaling: readonly string[];
  /** STUN and TURN servers for the peer connections. Use TURN across restrictive networks. */
  readonly iceServers?: readonly RTCIceServer[];
  /**
   * Signaling encryption secret for `y-webrtc`.
   *
   * Do not pass the room id. That value is in shareable join URLs and is the
   * signaling topic, so the signaling host already has it. Put a secret in the
   * URL fragment as `#collab=...` — fragments are not sent to the server — and
   * pass the same value here, or omit both and accept plaintext signaling.
   */
  readonly password?: string;
}

/** Owned WebRTC provider and provider-neutral collaboration resources. @public */
export interface WebrtcCollaborationHandle extends DocumentCollaborationHandle {
  /** The room's shared Yjs document, owned by this handle. */
  readonly ydoc: Y.Doc;
  /** The owned `y-webrtc` provider. `destroy()` destroys it. */
  readonly provider: WebrtcProvider;
  /**
   * Local changes no peer has received: made while no peer was connected, and not synced
   * since. A WebRTC room has no server, so these changes exist only in this browser.
   */
  unsyncedChanges(): number;
  /** Call `listener` when `unsyncedChanges()` changes. Returns the unsubscribe function. */
  subscribeUnsyncedChanges(listener: () => void): () => void;
}

export { createCollaborationRoomId, validateRoomId } from './room-id.ts';

const ROOM_SECRET_PATTERN = /^[A-Za-z0-9_-]{24,256}$/;

const COLLAB_FRAGMENT_PREFIX = '#collab=';

/**
 * Resolve the `y-webrtc` signaling password.
 *
 * The room id is public (query string and signaling topic), so it is never the
 * default key. An explicit `password` wins. Otherwise a `#collab=` URL fragment
 * is used: the fragment never reaches the signaling host, and two peers who
 * opened the same link share it.
 *
 * Residual: a host that passes neither value gets no encryption. Anyone who
 * has the full link, including the fragment, can decrypt — that is join
 * access, not a separate authorization check. A secret that never appears in
 * the URL at all cannot be agreed from the link alone.
 *
 * @internal
 */
export function resolveWebrtcRoomPassword(options: {
  readonly password?: string;
  readonly href?: string;
}): string | undefined {
  const explicit = options.password?.trim() ?? '';
  if (explicit.length > 0) return explicit;
  return passwordFromUrlFragment(options.href);
}

const passwordFromUrlFragment = (href?: string): string | undefined => {
  const source =
    href ??
    (typeof globalThis.location === 'object' && globalThis.location !== null
      ? String(globalThis.location.href ?? '')
      : '');
  if (source.length === 0) return undefined;
  let hash: string;
  try {
    hash = new URL(source).hash;
  } catch {
    return undefined;
  }
  if (!hash.startsWith(COLLAB_FRAGMENT_PREFIX)) return undefined;
  let secret: string;
  try {
    secret = decodeURIComponent(hash.slice(COLLAB_FRAGMENT_PREFIX.length));
  } catch {
    return undefined;
  }
  if (!ROOM_SECRET_PATTERN.test(secret)) return undefined;
  return secret;
};

/**
 * Frame oversize messages on every peer of one provider.
 *
 * A document sync exceeds the single-message ceiling of a data channel, so each
 * `simple-peer` instance needs the chunking shim before its channel opens. The
 * room is created inside a `key` continuation registered by the provider
 * constructor, so a continuation registered here runs once the room exists.
 * Wrapping `webrtcConns.set` then catches every connection at creation, which is
 * always before its channel carries data.
 */
const installChunkedTransport = (
  provider: WebrtcProvider,
  health: Pick<LinkHealth, 'abandoned' | 'delivered'>
): void => {
  void Promise.resolve(provider.key).then(() => {
    const room = provider.room;
    if (!room) return;
    const connections = room.webrtcConns;
    const attach = (peerId: string, connection: { readonly peer: unknown }): void => {
      installChunkedFraming(connection.peer as ChunkablePeer, {
        onAbandonedMessage: () => health.abandoned(peerId),
        onDeliveredMessage: () => health.delivered(peerId),
      });
    };
    for (const [peerId, connection] of connections) attach(peerId, connection);
    const originalSet = connections.set.bind(connections);
    connections.set = (peerId, connection) => {
      attach(peerId, connection);
      return originalSet(peerId, connection);
    };
  });
};

/**
 * Create one owned `y-webrtc` room and provider-neutral collaboration session.
 *
 * The room reaches only the signaling servers in `signaling`. It never falls back to public
 * endpoints. The first room applies the same scoping to every `y-webrtc` provider in the
 * page, including providers the host creates directly. A provider created before the first
 * room keeps its own `destroy()`: call its `disconnect()` first to close its signaling.
 *
 * @throws `TypeError` (as a rejection) when `roomId` is invalid, or `signaling` is not an
 * array of `ws://` or `wss://` URLs without a fragment. No connection opens.
 * @public
 */
export async function createWebrtcCollaboration(
  options: CreateWebrtcCollaborationOptions
): Promise<WebrtcCollaborationHandle> {
  const roomId = validateRoomId(options.roomId);
  const signaling = requireSignaling(options.signaling);
  // `y-webrtc` shares one connection per URL across the page; keep this room on its own. The
  // scope also makes `provider.destroy()` close the provider's signaling connections.
  installSignalingScope();
  const password = resolveWebrtcRoomPassword({ password: options.password });
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  let provider: WebrtcProvider | null = null;
  // Bound once the session exists; a link can only lose a message after the room is up.
  let linkHealth: Pick<LinkHealth, 'abandoned' | 'delivered'> = { abandoned() {}, delivered() {} };
  const connectProvider = (): WebrtcProvider => {
    const created = new WebrtcProvider(roomId, ydoc, {
      awareness,
      signaling: [...signaling],
      ...(password !== undefined ? { password } : {}),
      ...(options.iceServers
        ? {
            peerOpts: {
              config: {
                iceServers: options.iceServers.map((server) => ({ ...server })),
              },
            },
          }
        : {}),
    });
    installChunkedTransport(created, {
      abandoned: (peerId) => linkHealth.abandoned(peerId),
      delivered: (peerId) => linkHealth.delivered(peerId),
    });
    return created;
  };
  let handle: DocumentCollaborationHandle;
  try {
    // 'join' reads already-synced shared state and 'create-or-join' probes for it, so both
    // need the provider connected before the factory runs. 'create' seeds first, so nothing
    // half-seeded is broadcast.
    if (options.bootstrap.kind !== 'create') provider = connectProvider();
    handle = await createDocumentCollaboration({
      ydoc,
      awareness,
      documentId: roomId,
      identity: options.identity,
      bootstrap: options.bootstrap,
      offlineEditing: options.offlineEditing,
    });
    if (!provider) provider = connectProvider();
  } catch (error) {
    provider?.destroy();
    awareness.destroy();
    ydoc.destroy();
    throw error;
  }
  if (!provider) {
    handle.destroy();
    awareness.destroy();
    ydoc.destroy();
    throw new Error('WebRTC provider did not initialize');
  }
  const connectedProvider = provider;

  const session = handle.session;
  // An incomplete chunked message closes only that peer connection (see
  // `webrtc-chunking.ts`). y-webrtc announces again on close, so the peers reconnect and
  // resync; the session stays usable instead of ending on one slow channel. A link that keeps
  // failing is reported, because the room's own status cannot see one peer. The room stays
  // `ready`: the other peers still receive every edit, and with `offlineEditing: false` a
  // `disconnected` status would pause editing for everyone over one link.
  let signalingConnected = true;
  const health = createLinkHealth(linkHealthStatus(session, () => signalingConnected));
  linkHealth = health;
  const onStatus = (event: { readonly connected: boolean }): void => {
    signalingConnected = event.connected;
    if (event.connected) health.reset();
    session.setTransportStatus(
      event.connected ? 'ready' : 'disconnected',
      event.connected ? undefined : 'transport-disconnected',
      event.connected ? undefined : 'webrtc disconnected'
    );
  };
  connectedProvider.on('status', onStatus);
  const unsynced = trackUnsyncedChanges(ydoc, connectedProvider);

  let destroyed = false;
  return Object.freeze({
    get document() {
      return handle.document;
    },
    session,
    ydoc,
    provider: connectedProvider,
    unsyncedChanges: () => unsynced.count(),
    subscribeUnsyncedChanges: (listener: () => void) => unsynced.subscribe(listener),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      connectedProvider.off('status', onStatus);
      unsynced.destroy();
      health.destroy();
      handle.destroy();
      connectedProvider.destroy();
      awareness.destroy();
      ydoc.destroy();
    },
  });
}
