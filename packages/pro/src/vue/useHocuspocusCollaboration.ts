/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import {
  computed,
  getCurrentInstance,
  readonly,
  shallowRef,
  toValue,
  watch,
  type MaybeRefOrGetter,
  type Ref,
} from 'vue';
import type * as Y from 'yjs';
import type { HocuspocusProvider } from '@hocuspocus/provider';
import type {
  CollaborationFailure,
  CollaborationIdentity,
} from '@docx-editor.dev/core/collaboration';
import type { EditorModule } from '@docx-editor.dev/core/editor';
import type { CollaborationBootstrap, CollaborationSession } from '../collaboration/types.ts';
import type { ProLicenseOptions } from '../license.ts';
import {
  EMPTY_MODULES,
  useCollaborationRoom,
  type CollaborationRoomHandle,
} from './collaboration-room.ts';

export type { CollaborationSession };

/** Bootstrap for one Hocuspocus room. @public */
export type UseHocuspocusCollaborationBootstrap = CollaborationBootstrap;

/** Arguments for {@link UseHocuspocusCollaborationReturn.connect}. @public */
export interface UseHocuspocusCollaborationConnectOptions {
  /** Hocuspocus server WebSocket URL, for example `wss://collab.example.test`. */
  readonly url: string;
  /** Room name on the server, also the document id. Make one with `createCollaborationRoomId`. */
  readonly roomId: string;
  /**
   * Authentication token the provider sends in its auth handshake. Pass a callback and the
   * provider re-evaluates it on every reconnect, which is how expiring JWTs renew.
   */
  readonly token?: string | (() => string | Promise<string>);
  /** The local participant. Recorded as the author of this replica's changes. */
  readonly identity: CollaborationIdentity;
  /** Whether to seed the room, join it, or let the peers decide. */
  readonly bootstrap: UseHocuspocusCollaborationBootstrap;
  /** Bound on the wait for the server's initial sync. Default 30000 ms. */
  readonly syncedTimeoutMs?: number;
  /**
   * Admit local edits while the transport is `disconnected`. Buffered updates merge on
   * reconnect. On by default; pass `false` to pause editing while disconnected. See
   * {@link CreateDocumentCollaborationOptions.offlineEditing}.
   */
  readonly offlineEditing?: boolean;
}

interface HocuspocusRoomHandle extends CollaborationRoomHandle {
  readonly ydoc?: Y.Doc;
  readonly provider?: HocuspocusProvider;
}

type HocuspocusCreateRoom = (
  options: UseHocuspocusCollaborationConnectOptions
) => Promise<HocuspocusRoomHandle>;

/**
 * Test-only room factory. Not re-exported from `@docx-editor.dev/pro/vue/hocuspocus`.
 *
 * @internal
 */
export const HOCUSPOCUS_CREATE_ROOM_FOR_TESTS: unique symbol = Symbol(
  'useHocuspocusCollaboration.createRoom'
);

interface InjectedHocuspocusCollaborationOptions extends UseHocuspocusCollaborationOptions {
  readonly [HOCUSPOCUS_CREATE_ROOM_FOR_TESTS]?: HocuspocusCreateRoom;
}

/** Input for {@link useHocuspocusCollaboration}. @public */
export interface UseHocuspocusCollaborationOptions extends ProLicenseOptions {
  /**
   * Host modules. The hook adds `collaborationModule` when a room is ready.
   * A host collaboration contribution is a configuration error and throws.
   */
  readonly modules?: readonly EditorModule[];
  /**
   * Connect this room when the composable starts. Omit it and call
   * {@link UseHocuspocusCollaborationReturn.connect} after the user chooses a room.
   * A different room, server, bootstrap kind, or `actorId` leaves the old room and
   * connects the new one, and `null` leaves. A room opened with `connect` stays.
   */
  readonly room?: UseHocuspocusCollaborationConnectOptions | null;
}

/** Values {@link useHocuspocusCollaboration} returns. @public */
export interface UseHocuspocusCollaborationReturn {
  /**
   * The room's document as `.docx` bytes, or null until the room is ready. The first read
   * writes the bytes. To check whether the room is ready, read `session`.
   */
  readonly document: Readonly<Ref<Uint8Array | null>>;
  /** Modules to pass to the editor. They include the collaboration module once ready. */
  readonly modules: Readonly<Ref<readonly EditorModule[]>>;
  /** The live session for status and presence. Null while no room is connected. */
  readonly session: Readonly<Ref<CollaborationSession | null>>;
  /**
   * The room's shared Yjs document, owned by the composable. Null while no room is
   * connected.
   *
   * Read-only escape hatch: observe it or wire additional providers, but leave teardown to
   * the composable.
   */
  readonly ydoc: Readonly<Ref<Y.Doc | null>>;
  /**
   * The owned `@hocuspocus/provider` instance. Null while no room is connected.
   *
   * Read-only escape hatch for transport-level access (`disconnect()`/`connect()`,
   * server events). The composable destroys it on leave and unmount.
   */
  readonly provider: Readonly<Ref<HocuspocusProvider | null>>;
  /** True while a connect is in progress. */
  readonly pending: Readonly<Ref<boolean>>;
  /**
   * Local changes the server has not confirmed yet. More than zero while edits made offline
   * wait for the connection, and for a moment after each edit while online. Warn before the
   * page closes while it is above zero, or those edits are lost:
   *
   * @example
   * ```ts
   * const warn = (event: BeforeUnloadEvent) => {
   *   if (unsyncedChanges.value > 0) event.preventDefault();
   * };
   * onMounted(() => window.addEventListener('beforeunload', warn));
   * onBeforeUnmount(() => window.removeEventListener('beforeunload', warn));
   * ```
   */
  readonly unsyncedChanges: Readonly<Ref<number>>;
  /** The connect failure or session failure, or null. Check it before `document`. */
  readonly error: Readonly<Ref<CollaborationFailure | null>>;
  /**
   * Connect a room. RESOLVES with the failure, or null on success — it does not reject.
   *
   * A rejection carried nothing the resolved value does not, and it made the ordinary call
   * site wrong by default: `onClick={() => connect(options)}` produced an unhandled rejection
   * on every failed connect. `error` reports the same failure for renderers.
   */
  readonly connect: (
    options: UseHocuspocusCollaborationConnectOptions
  ) => Promise<CollaborationFailure | null>;
  /**
   * Destroy the room and carry on editing locally.
   *
   * The current bytes live in the editor, not in this composable, so the argument is
   * required: pass the bytes `editor.save()` resolves with, as `new Uint8Array(saved)` after
   * a `null` check, to keep what the room typed. The host remounts the editor from exactly
   * these bytes.
   */
  readonly leave: (nextDocument: Uint8Array) => void;
  /**
   * Recover a session that reached status `error`: leave with `nextDocument`, then connect
   * again to the same room with the same identity, url, and token.
   *
   * The reconnect always uses bootstrap `{ kind: 'join' }`, because the server still holds
   * the room. When the server no longer holds it, the rejoin resolves with
   * `initialization-timeout` — nothing is lost, because `nextDocument` (your saved bytes)
   * stays mounted locally. A connect that failed also counts as the prior attempt, so
   * rejoin retries it as a joiner. Resolves with the failure, or `null` on success.
   *
   * @example
   * ```ts
   * const saved = await editorRef.value?.save();
   * if (saved) {
   *   const failure = await rejoin(new Uint8Array(saved));
   *   if (failure) console.warn(failure.code);
   * }
   * ```
   */
  readonly rejoin: (nextDocument: Uint8Array) => Promise<CollaborationFailure | null>;
}

function roomKeyOf(room: UseHocuspocusCollaborationConnectOptions | null | undefined): string {
  if (!room) return '';
  return `${room.url}:${room.roomId}:${room.bootstrap.kind}:${room.identity.actorId}`;
}

async function defaultCreateRoom(
  options: UseHocuspocusCollaborationConnectOptions
): Promise<HocuspocusRoomHandle> {
  const { createHocuspocusCollaboration } = await import('../collaboration/hocuspocus.ts');
  return createHocuspocusCollaboration(options);
}

function createRoomOf(
  options: UseHocuspocusCollaborationOptions | null | undefined
): HocuspocusCreateRoom {
  return (
    (options as InjectedHocuspocusCollaborationOptions | null | undefined)?.[
      HOCUSPOCUS_CREATE_ROOM_FOR_TESTS
    ] ?? defaultCreateRoom
  );
}

/**
 * Own a Hocuspocus collaboration room for a Vue host.
 *
 * The default Pro Vue entry does not import this composable. Import it from
 * `@docx-editor.dev/pro/vue/hocuspocus` so a review-only bundle does not load
 * a network provider.
 *
 * @public
 */
export function useHocuspocusCollaboration(
  options?: MaybeRefOrGetter<UseHocuspocusCollaborationOptions | null>
): UseHocuspocusCollaborationReturn {
  const instance = getCurrentInstance();
  const state = useCollaborationRoom<
    UseHocuspocusCollaborationConnectOptions,
    HocuspocusRoomHandle
  >({
    // The composable name is part of the key: one component instance can own a Hocuspocus
    // room and a WebRTC room at once, and a shared `vue:${uid}` key would make each adopt
    // destroy the other's room.
    ownerKey: `vue-hocuspocus:${String(instance?.uid ?? 'anonymous')}`,
    hookName: 'useHocuspocusCollaboration',
    createRoomOf: () => createRoomOf(toValue(options)),
    hostModulesOf: () => toValue(options)?.modules ?? EMPTY_MODULES,
    licenseKeyOf: () => toValue(options)?.licenseKey,
    autoRoomOf: () => toValue(options)?.room ?? null,
    autoKeyOf: () => roomKeyOf(toValue(options)?.room),
    rejoinOptionsOf: (last) => ({ ...last, bootstrap: { kind: 'join' } }),
    identityOf: (room) => room.identity,
  });

  const unsyncedChanges = shallowRef(0);
  watch(
    () => state.room.value?.provider ?? null,
    (provider, _previous, onCleanup) => {
      unsyncedChanges.value = provider?.unsyncedChanges ?? 0;
      if (!provider) return;
      const update = (): void => {
        unsyncedChanges.value = provider.unsyncedChanges;
      };
      provider.on('unsyncedChanges', update);
      onCleanup(() => provider.off('unsyncedChanges', update));
    },
    { immediate: true }
  );

  return {
    document: readonly(state.document),
    modules: readonly(state.modules),
    session: readonly(state.session),
    ydoc: computed(() => state.room.value?.ydoc ?? null),
    provider: computed(() => state.room.value?.provider ?? null),
    pending: readonly(state.pending),
    unsyncedChanges: readonly(unsyncedChanges),
    error: readonly(state.error),
    connect: state.connect,
    leave: state.leave,
    rejoin: state.rejoin,
  };
}
