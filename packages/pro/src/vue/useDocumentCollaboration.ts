/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { getCurrentInstance, readonly, toValue, type MaybeRefOrGetter, type Ref } from 'vue';
import type { CollaborationFailure } from '@docx-editor.dev/core/collaboration';
import type { EditorModule } from '@docx-editor.dev/core/editor';
import type { CollaborationSession } from '../collaboration/types.ts';
import type { CreateDocumentCollaborationOptions } from '../collaboration/document-session.ts';
import type { ProLicenseOptions } from '../license.ts';
import {
  EMPTY_MODULES,
  useCollaborationRoom,
  type CollaborationRoomHandle,
} from './collaboration-room.ts';

/**
 * Arguments for {@link UseDocumentCollaborationReturn.connect}: the
 * `createDocumentCollaboration` options. The consumer owns `ydoc`, `awareness`, and
 * whatever provider replicates them.
 *
 * @public
 */
export type UseDocumentCollaborationConnectOptions = CreateDocumentCollaborationOptions;

type DocumentCreateRoom = (
  options: UseDocumentCollaborationConnectOptions
) => Promise<CollaborationRoomHandle>;

/**
 * Test-only room factory. Not re-exported from `@docx-editor.dev/pro/vue`.
 *
 * @internal
 */
export const DOCUMENT_CREATE_ROOM_FOR_TESTS: unique symbol = Symbol(
  'useDocumentCollaboration.createRoom'
);

interface InjectedDocumentCollaborationOptions extends UseDocumentCollaborationOptions {
  readonly [DOCUMENT_CREATE_ROOM_FOR_TESTS]?: DocumentCreateRoom;
}

/** Input for {@link useDocumentCollaboration}. @public */
export interface UseDocumentCollaborationOptions extends ProLicenseOptions {
  /**
   * Host modules. The composable adds `collaborationModule` when a room is ready.
   * A host collaboration contribution is a configuration error and throws.
   */
  readonly modules?: readonly EditorModule[];
  /**
   * Connect this room when the composable starts. Omit it and call
   * {@link UseDocumentCollaborationReturn.connect} after the host has a `ydoc` and a room.
   * A different room, server, bootstrap kind, or `actorId` leaves the old room and
   * connects the new one, and `null` leaves. A room opened with `connect` stays.
   */
  readonly room?: UseDocumentCollaborationConnectOptions | null;
}

/** Values {@link useDocumentCollaboration} returns. @public */
export interface UseDocumentCollaborationReturn {
  /**
   * The room's document as `.docx` bytes, or null until the room is ready. The first read
   * writes the bytes. To check whether the room is ready, read `session`.
   */
  readonly document: Readonly<Ref<Uint8Array | null>>;
  /** Modules to pass to the editor. They include the collaboration module once ready. */
  readonly modules: Readonly<Ref<readonly EditorModule[]>>;
  /** The live session for status and presence. Null while no room is connected. */
  readonly session: Readonly<Ref<CollaborationSession | null>>;
  /** True while a connect is in progress. */
  readonly pending: Readonly<Ref<boolean>>;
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
    options: UseDocumentCollaborationConnectOptions
  ) => Promise<CollaborationFailure | null>;
  /**
   * Destroy the session and carry on editing locally.
   *
   * The current bytes live in the editor, not in this composable, so the argument is
   * required: pass `await editor.save()` to keep what the room typed. The consumer still
   * owns `ydoc` and its provider; the composable destroys only the session it created.
   */
  readonly leave: (nextDocument: Uint8Array) => void;
}

async function defaultCreateRoom(
  options: UseDocumentCollaborationConnectOptions
): Promise<CollaborationRoomHandle> {
  const { createDocumentCollaboration } = await import('../collaboration/document-session.ts');
  return createDocumentCollaboration(options);
}

function createRoomOf(
  options: UseDocumentCollaborationOptions | null | undefined
): DocumentCreateRoom {
  return (
    (options as InjectedDocumentCollaborationOptions | null | undefined)?.[
      DOCUMENT_CREATE_ROOM_FOR_TESTS
    ] ?? defaultCreateRoom
  );
}

function roomKeyOf(room: UseDocumentCollaborationConnectOptions | null | undefined): string {
  if (!room) return '';
  return `${room.documentId}:${room.bootstrap.kind}:${room.identity.actorId}`;
}

/**
 * Own a provider-agnostic collaboration session for a Vue host.
 *
 * The consumer creates the `ydoc`, the awareness, and whatever provider replicates them
 * (WebSocket, WebRTC, offline persistence); this composable owns only the document session
 * over them, with the same remount-safe lifecycle as `useWebrtcCollaboration`. It imports
 * no network provider.
 *
 * @public
 */
export function useDocumentCollaboration(
  options?: MaybeRefOrGetter<UseDocumentCollaborationOptions | null>
): UseDocumentCollaborationReturn {
  const instance = getCurrentInstance();
  const state = useCollaborationRoom<
    UseDocumentCollaborationConnectOptions,
    CollaborationRoomHandle
  >({
    ownerKey: `vue-document:${String(instance?.uid ?? 'anonymous')}`,
    hookName: 'useDocumentCollaboration',
    createRoomOf: () => createRoomOf(toValue(options)),
    hostModulesOf: () => toValue(options)?.modules ?? EMPTY_MODULES,
    licenseKeyOf: () => toValue(options)?.licenseKey,
    autoRoomOf: () => toValue(options)?.room ?? null,
    autoKeyOf: () => roomKeyOf(toValue(options)?.room),
    // This composable does not expose rejoin: the consumer owns `ydoc`, `awareness`, and
    // the provider, and a replica that errored needs fresh resources the composable cannot
    // create. The shared machinery still requires the mapping, so pin it to a join — a
    // recovery must never re-seed the room from stale local bytes.
    rejoinOptionsOf: (last) => ({ ...last, bootstrap: { kind: 'join' } }),
    identityOf: (room) => room.identity,
  });

  return {
    document: readonly(state.document),
    modules: readonly(state.modules),
    session: readonly(state.session),
    pending: readonly(state.pending),
    error: readonly(state.error),
    connect: state.connect,
    leave: state.leave,
  };
}
