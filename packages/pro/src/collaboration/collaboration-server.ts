/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The server half of a collaboration room, as one Hocuspocus extension.
 *
 * A room server has to do several things in the right hooks: refuse a client of another
 * collaboration format before it syncs, prepare the room document before any update reaches
 * it, refuse a replica of an earlier room generation, and check a saved room before it
 * becomes the live one. `collaborationServerExtension` does them in one extension, so a
 * server cannot leave one out.
 *
 * With `storage`, the extension also loads and stores the room. Each complete export keeps
 * a `.docx` beside the state, with a digest of the state it was exported from. Every
 * build reads a `.docx`, so a later build with another collaboration format creates the
 * room again from that export when it loads the room, and checks the result against it.
 */
import * as Y from 'yjs';
import { pendingRoomCheck, readCollaborationDocument } from './document-read.ts';
import {
  assertCollaborationFormatCompatibility,
  readCollaborationFormatVersion,
} from './document-format.ts';
import { CollaborationSchemaError } from './errors.ts';
import { COLLABORATION_FORMAT_PARAMETER } from './format-parameter.ts';
import {
  checkCollaborationRoomGeneration,
  compactCollaborationState,
  type CollaborationRoomGatePayload,
  type CompactCollaborationStateOptions,
} from './room-generation.ts';
import {
  collaborationMigrationNeed,
  migrateCollaborationRoom,
  storedRoomNeed,
} from './room-migration.ts';
import { awaitingUpdates } from './document/yjs-items.ts';
import { lastRoomStore, orderedRoomStores } from './room-store-order.ts';
import { prepareCollaborationServerDocument } from './server-document.ts';
import { COLLABORATION_FORMAT_VERSION } from './document-format.ts';
import {
  COLLABORATION_UPGRADE_PARAMETER,
  drainMessage,
  drainedIdOf,
  formatRefusalOf,
  formatDiagnostic,
  isUpgradeCapable,
} from './room-upgrade.ts';

/**
 * The largest saved state, in bytes, that the server upgrades while it loads the room.
 *
 * An upgrade creates the room again from its export on the server's thread, and every
 * other room on the process waits meanwhile. A room state is much larger than its `.docx`
 * file: on a laptop, a 75 KB document was 4 MiB of state and upgraded in 0.5 seconds, and a
 * 521-page document was 46 MiB and took 7 seconds. The default admits both. A larger room
 * is refused, for a job outside the server to upgrade.
 */
const DEFAULT_MAX_UPGRADE_STATE_BYTES = 64 * 1024 * 1024;

/** How long a room hold lasts without renewal. */
const DEFAULT_HOLD_MS = 30_000;

/** The close code for the sockets of a room that storage replaced under this server. */
const SUPERSEDED_CLOSE_CODE = 4410;

/** How long a drain waits for its clients. */
const DEFAULT_DRAIN_TIMEOUT_MS = 2000;

import type {
  CollaborationBackfillResult,
  CollaborationDrainResult,
  CollaborationRoomHolder,
  CollaborationRoomStorage,
  CollaborationRoomUpgradeRefusal,
  CollaborationServerConnection,
  CollaborationServerEvent,
  CollaborationServerExtension,
  CollaborationServerInstance,
  CollaborationServerLoad,
  CollaborationServerOptions,
  CollaborationServerSocket,
  CollaborationServerStore,
  StoredCollaborationRoom,
} from './collaboration-server-types.ts';

export type * from './collaboration-server-types.ts';

/** Runs before every other extension and your own hooks, and after a telemetry wrapper. */
const EXTENSION_PRIORITY = Number.MAX_SAFE_INTEGER - 1;

/** An error that Hocuspocus sends to the client as the reason of its refusal. */
function refusal(reason: string, cause?: unknown): Error & { readonly reason: string } {
  return Object.assign(new Error(reason, cause === undefined ? undefined : { cause }), { reason });
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  // The digest reads only a view over an `ArrayBuffer`; any other view is copied once.
  const view =
    bytes.buffer instanceof ArrayBuffer ? (bytes as Uint8Array<ArrayBuffer>) : bytes.slice();
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', view));
  let hex = '';
  for (const byte of digest) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

const FORMAT_MISMATCHES = new Set([
  'collaboration-format-mismatch',
  'protocol-version-mismatch',
  'schema-version-mismatch',
]);

/**
 * The collaboration room checks, as one Hocuspocus extension.
 *
 * The admission and load checks run before your other extensions and your own hooks:
 *
 * - `onAuthenticate` refuses incompatible clients before synchronization. With the upgrade
 *   protocol, use `collaborationUpgradeActionOf` to distinguish an outdated client from
 *   an outdated server. A generic `collaboration-format-mismatch` gives no upgrade direction.
 *   Check access in your own `onAuthenticate`.
 * - `onLoadDocument` prepares the room document before any update reaches it.
 * - `afterLoadDocument` flushes the loaded room, so the first participant receives it once.
 * - `beforeHandleMessage` refuses a replica of an earlier room generation.
 *
 * With `storage`, the extension also loads and stores the room:
 *
 * - A stored room is checked before it becomes the live room: it must be in this build's
 *   format and must export as a complete document.
 * - A stored room of an earlier format is created again from its stored export, checked
 *   against that export, and stored. The room keeps its ID. A replica that still holds the
 *   earlier room is refused with `room-generation-changed`, and rejoins.
 * - A save with no export must preserve the previous DOCX and its digest.
 * - The final save runs after the other configured `beforeUnloadDocument` hooks.
 *   Do not wait for that save inside those hooks.
 * - On load, this server can rebuild missing or stale exports for rooms of its own format.
 *   An older format needs a matching export before upgrade. A failed backup stops the
 *   upgrade and emits `room-upgrade-refused` with code `backup-failed`.
 *
 * Do not load or store the room in your own hooks when you pass `storage`.
 *
 * The upgraded room is checked against the export, not against the earlier state, which
 * this build cannot read. The digest is the only link between the two: store each export
 * with the digest it came with, and never one without the other.
 *
 * Keep one owner per room. Overlapping deployments require atomic holds and conditional
 * saves that check both the live owner and the expected state. Otherwise, stop the old
 * writers and finish their saves before starting the replacement servers.
 *
 * @example
 * ```ts
 * import { Server } from '@hocuspocus/server';
 * import { collaborationServerExtension } from '@docx-editor.dev/pro/collaboration';
 *
 * const server = new Server({
 *   port: 1234,
 *   onAuthenticate,
 *   extensions: [collaborationServerExtension({ storage: { load: loadRoom, save: saveRoom } })],
 * });
 * ```
 *
 * @throws `TypeError` when `maxUpgradeStateBytes` or `exportIntervalMs` is not a number of
 * 0 or more.
 * @public
 */
export function collaborationServerExtension(
  options: CollaborationServerOptions = {}
): CollaborationServerExtension {
  const { storage, createRoom } = options;
  const upgradeOnLoad = options.upgradeOnLoad ?? true;
  const maxUpgradeStateBytes = options.maxUpgradeStateBytes ?? DEFAULT_MAX_UPGRADE_STATE_BYTES;
  if (!Number.isFinite(maxUpgradeStateBytes) || maxUpgradeStateBytes < 0) {
    throw new TypeError('maxUpgradeStateBytes must be a number of bytes, 0 or more.');
  }
  const exportIntervalMs = options.exportIntervalMs ?? 0;
  if (!Number.isFinite(exportIntervalMs) || exportIntervalMs < 0) {
    throw new TypeError('exportIntervalMs must be a number of milliseconds, 0 or more.');
  }
  const compactOptions: CompactCollaborationStateOptions | null =
    options.compactOnLoad === true ? {} : options.compactOnLoad || null;
  /** Last full export check, including a check whose incomplete DOCX we discarded. */
  const checkedAt = new Map<string, number>();
  // Keep the obligation to check the first complete state even if the missing
  // update arrives during an export interval. Only an interval needs a reader.
  const waiting = new Map<string, ReturnType<typeof pendingRoomCheck> | null>();
  const forgetReader = (name: string) => {
    waiting.get(name)?.destroy();
    waiting.delete(name);
  };
  /** Open rooms whose last store wrote no export. */
  const staleExports = new Set<string>();
  /** Rooms with a failed save or an unreadable update. Retry the save before unload. */
  const unsaved = new Set<string>();
  const readClientFormat =
    options.readClientFormat ??
    ((connection: CollaborationServerConnection) =>
      connection.requestParameters.get(COLLABORATION_FORMAT_PARAMETER));

  const serverId = options.serverId ?? globalThis.crypto.randomUUID();
  const holdMs = options.holdMs ?? DEFAULT_HOLD_MS;
  if (!Number.isFinite(holdMs) || holdMs < 0) {
    throw new TypeError('holdMs must be a number of milliseconds, 0 or more.');
  }
  let instance:
    | (CollaborationServerInstance & {
        readonly loadingDocuments?: ReadonlyMap<string, Promise<Y.Doc>>;
      })
    | null = null;
  /** The digest of the state this server last read or stored, for each open room. */
  const lastDigest = new Map<string, string | null>();
  /** Open rooms that storage replaced under this server. Their state is never stored. */
  const superseded = new Set<string>();
  /** Open rooms this server holds in storage. */
  const held = new Map<string, CollaborationRoomHolder>();
  // A delayed release or renewal still identifies its owner by serverId after lease expiry.
  // Never reuse that identity for this room until storage finishes the previous operation.
  const releasing = new Set<string>();
  const roomNames = new WeakMap<Y.Doc, string>();
  // A retry reuses the room name and server ID, but has a different document.
  const loadResults = new WeakMap<Y.Doc, Promise<boolean>>();
  const renewing = new Set<string>();
  let holdTimer: ReturnType<typeof setInterval> | null = null;
  /** Each room's connected sockets and whether they support drain requests. */
  const socketsByRoom = new Map<string, Map<string, boolean>>();
  /** The servers whose `destroy` drains first. */
  const drainsOnStop = new WeakSet<object>();
  /** The running drain: its ID and how many clients answered. */
  let draining: { readonly id: string; answer(room: string, socket: string): void } | null = null;
  const isCapable = (parameters: URLSearchParams | undefined): boolean =>
    isUpgradeCapable(parameters?.get(COLLABORATION_UPGRADE_PARAMETER));

  const emit = (event: CollaborationServerEvent): void => {
    try {
      options.onEvent?.(event);
    } catch {
      // A failing log sink must not refuse a room.
    }
  };

  /** Store the room on the condition that storage holds the state this server last saw. */
  const saveRoom = async (
    store: CollaborationRoomStorage,
    roomName: string,
    room: StoredCollaborationRoom,
    replaces: string | null
  ): Promise<boolean> => {
    if (
      (await store.save(roomName, room, {
        replaces,
        ...(held.has(roomName) ? { serverId } : {}),
      })) === false
    )
      return false;
    lastDigest.set(roomName, await sha256Hex(room.state));
    return true;
  };

  const conflict = (roomName: string): void => {
    if (superseded.has(roomName)) return;
    superseded.add(roomName);
    forgetReader(roomName);
    unsaved.delete(roomName);
    staleExports.delete(roomName);
    emit({ type: 'room-store-conflict', roomName });
    // Close the sockets, not only the room's connections on them: a client opens a new
    // socket by itself, and its next request is answered with the state of the deployment.
    for (const connection of instance?.documents.get(roomName)?.getConnections?.() ?? []) {
      try {
        connection.webSocket?.close(SUPERSEDED_CLOSE_CODE, 'room-upgrade-pending');
      } catch {
        // A socket that is closed already needs nothing.
      }
    }
  };

  const renewHolds = (store: CollaborationRoomStorage): void => {
    for (const [roomName, previous] of held) {
      if (superseded.has(roomName)) continue;
      if (previous.until <= Date.now()) {
        conflict(roomName);
        continue;
      }
      if (renewing.has(roomName)) continue;
      renewing.add(roomName);
      const next = { ...previous, until: Date.now() + holdMs };
      void Promise.resolve()
        .then(() => store.hold?.(roomName, next, serverId))
        .then((ok) => {
          if (held.get(roomName) !== previous) return;
          if (ok === false) conflict(roomName);
          else held.set(roomName, next);
        })
        .catch(() => {
          // Retry only while the last confirmed hold remains valid.
        })
        .finally(() => renewing.delete(roomName));
    }
  };

  const takeHold = async (store: CollaborationRoomStorage, roomName: string): Promise<void> => {
    if (!store.hold || holdMs === 0) return;
    if (releasing.has(roomName) || renewing.has(roomName)) {
      emit({ type: 'room-upgrade-deferred', roomName, heldBy: serverId });
      throw refusal('room-upgrade-pending');
    }
    const holder = { serverId, format: COLLABORATION_FORMAT_VERSION, until: Date.now() + holdMs };
    if ((await store.hold(roomName, holder, null)) === false) {
      const current = await store.load(roomName);
      if (current?.holder)
        emit({ type: 'room-upgrade-deferred', roomName, heldBy: current.holder.serverId });
      throw refusal('room-upgrade-pending');
    }
    held.set(roomName, holder);
    if (holdTimer === null) {
      holdTimer = setInterval(() => renewHolds(store), Math.max(1, Math.floor(holdMs / 3)));
      (holdTimer as { unref?: () => void }).unref?.();
    }
  };

  const releaseHold = async (roomName: string): Promise<void> => {
    if (!held.delete(roomName)) return;
    if (held.size === 0) stopHolds();
    releasing.add(roomName);
    try {
      await storage?.hold?.(roomName, null, serverId);
    } catch {
      // Storage expires the hold if a release fails.
    } finally {
      releasing.delete(roomName);
    }
  };

  const discardRoom = (name: string): Promise<void> => {
    forgetReader(name);
    checkedAt.delete(name);
    staleExports.delete(name);
    unsaved.delete(name);
    lastDigest.delete(name);
    socketsByRoom.delete(name);
    superseded.delete(name);
    return releaseHold(name);
  };

  // Hocuspocus before 4.10 skips afterUnloadDocument if a later load hook fails. Observe
  // the full load here, but only wait in the save path. The load awaits our hook.
  const trackLoadResult = (name: string, document: Y.Doc): void => {
    const loading = instance?.loadingDocuments?.get(name);
    if (!loading) return;
    const accepted = loading.then(
      () => {
        loadResults.delete(document);
        return true;
      },
      () => {
        void discardRoom(name);
        return false;
      }
    );
    loadResults.set(document, accepted);
  };

  const stopHolds = (): void => {
    if (holdTimer !== null) clearInterval(holdTimer);
    holdTimer = null;
  };

  /** The other server that holds the room now, or null. */
  const holderElsewhere = (stored: StoredCollaborationRoom): CollaborationRoomHolder | null => {
    const holder = stored.holder;
    if (!holder || holder.serverId === serverId) return null;
    return typeof holder.until === 'number' && holder.until > Date.now() ? holder : null;
  };

  /** Refuse the load of a room of an earlier format, and say why to the operator only. */
  const refuseUpgrade = (
    roomName: string,
    reason: CollaborationRoomUpgradeRefusal,
    detail: Partial<Extract<CollaborationServerEvent, { type: 'room-upgrade-refused' }>> = {},
    cause?: unknown
  ): never => {
    emit({ ...detail, type: 'room-upgrade-refused', roomName, reason });
    // The client is of this build's format, so an upgrade of the client would not help.
    throw refusal('saved-room-unavailable', cause);
  };

  /** The state of a stored room of an earlier format, in this build's format, and stored. */
  const upgrade = async (
    store: CollaborationRoomStorage,
    roomName: string,
    stored: StoredCollaborationRoom
  ): Promise<Uint8Array> => {
    // That server can still accept edits, and an upgrade now would not contain them.
    const holder = holderElsewhere(stored);
    if (holder) {
      emit({ type: 'room-upgrade-deferred', roomName, heldBy: holder.serverId });
      throw refusal('room-upgrade-pending');
    }
    if (!upgradeOnLoad) return refuseUpgrade(roomName, 'disabled');
    if (!stored.export) return refuseUpgrade(roomName, 'no-export');
    if (stored.state.byteLength > maxUpgradeStateBytes) return refuseUpgrade(roomName, 'too-large');
    if (stored.export.stateDigest !== (await sha256Hex(stored.state))) {
      return refuseUpgrade(roomName, 'stale-export');
    }
    let migrated;
    try {
      migrated = await migrateCollaborationRoom({
        state: stored.state,
        exported: stored.export.docx,
      });
    } catch (error) {
      if (!(error instanceof CollaborationSchemaError)) throw error;
      return refuseUpgrade(roomName, 'error', { code: error.code }, error);
    }
    if (!migrated.ok) {
      if (migrated.reason !== 'check-failed') {
        // The need was `earlier-format` a moment ago, so the state changed under the load.
        return refuseUpgrade(roomName, 'error', { code: migrated.reason });
      }
      return refuseUpgrade(roomName, 'check-failed', {
        failed: migrated.report.failed,
        changedParts: migrated.report.changedParts,
        differencesAt: migrated.report.differences.map(({ part, paragraph }) => ({
          part,
          paragraph,
        })),
      });
    }
    let backup: 'completed' | 'not-configured' = 'not-configured';
    try {
      if (store.backUp) {
        await store.backUp(roomName, stored.state);
        backup = 'completed';
      }
    } catch (error) {
      // Storage errors can contain private paths or credentials. Only expose the stable code.
      return refuseUpgrade(roomName, 'error', { code: 'backup-failed' }, error);
    }
    // The check proved that the upgraded room holds the document of this export, so the
    // export stays, now as the export of the upgraded state.
    const saved = await saveRoom(
      store,
      roomName,
      {
        state: migrated.state,
        export: { docx: stored.export.docx, stateDigest: await sha256Hex(migrated.state) },
      },
      stored.export.stateDigest
    );
    if (!saved) {
      // Another server replaced the room in this time. The client loads that room next.
      emit({ type: 'room-store-conflict', roomName });
      throw refusal('room-upgrade-pending');
    }
    emit({
      type: 'room-upgraded',
      roomName,
      backup,
      from: migrated.report.from,
      to: migrated.report.to,
      hidden: migrated.report.hidden,
      hiddenAt: migrated.report.hiddenAt,
    });
    return migrated.state;
  };

  // Validate the applied part before accepting a room. A readable document
  // can still omit Yjs updates that await a predecessor.
  const checkStoredRoom = (
    roomName: string,
    state: Uint8Array,
    quiet = false
  ): { readonly docx: Uint8Array; readonly awaiting: boolean } => {
    const candidate = new Y.Doc();
    try {
      prepareCollaborationServerDocument(candidate);
      Y.applyUpdate(candidate, state);
      assertCollaborationFormatCompatibility(readCollaborationFormatVersion(candidate));
      return { docx: readCollaborationDocument(candidate), awaiting: awaitingUpdates(candidate) };
    } catch (error) {
      const code =
        error instanceof CollaborationSchemaError && FORMAT_MISMATCHES.has(error.code)
          ? error.code
          : 'invalid-saved-room';
      if (!quiet) emit({ type: 'room-load-refused', roomName, code });
      throw refusal(code, error);
    } finally {
      candidate.destroy();
    }
  };

  const loadFromStorage = async (
    store: CollaborationRoomStorage,
    payload: CollaborationServerLoad
  ) => {
    const roomName = payload.documentName;
    superseded.delete(roomName);
    const stored = await store.load(roomName);
    if (!stored) {
      lastDigest.set(roomName, null);
      const created = (await createRoom?.({ roomName, context: payload.context })) ?? null;
      if (!created) return;
      const checked = checkStoredRoom(roomName, created);
      if (checked.awaiting) waiting.set(roomName, null);
      // Hocuspocus does not store state applied during a load, so a restart before the
      // first edit would create the room a second time. The export goes with it: a room
      // that nobody edits is never stored again, and must still upgrade. A state that waits
      // for updates is stored without its partial export.
      const saved = await saveRoom(
        store,
        roomName,
        {
          state: created,
          export: checked.awaiting
            ? null
            : { docx: checked.docx, stateDigest: await sha256Hex(created) },
        },
        null
      );
      // Another server created the room in this time. The client loads that room next.
      if (!saved) throw refusal('room-upgrade-pending');
      Y.applyUpdate(payload.document, created);
      return;
    }
    let need;
    try {
      need = collaborationMigrationNeed(stored.state);
    } catch (error) {
      emit({ type: 'room-load-refused', roomName, code: 'invalid-saved-room' });
      throw refusal('invalid-saved-room', error);
    }
    if (need === 'later-format') {
      emit({ type: 'room-load-refused', roomName, code: 'collaboration-format-mismatch' });
      // A later server wrote the room, so the deployment has not reached this server yet.
      throw refusal(
        isCapable(payload.requestParameters)
          ? 'collaboration-server-outdated'
          : 'collaboration-format-mismatch'
      );
    }
    if (need === 'earlier-format') {
      // The migration read the upgraded room as a complete document already.
      Y.applyUpdate(payload.document, await upgrade(store, roomName, stored));
      return;
    }
    const holder = holderElsewhere(stored);
    if (holder && store.hold && holdMs > 0) {
      emit({ type: 'room-upgrade-deferred', roomName, heldBy: holder.serverId });
      throw refusal('room-upgrade-pending');
    }
    const { docx, awaiting } = checkStoredRoom(roomName, stored.state);
    if (awaiting) waiting.set(roomName, null);
    // The room loads as it was stored when a compaction fails: the check above passed. A
    // state that waits for updates loads as it was stored, so that they can still arrive.
    const compacted =
      compactOptions && !awaiting
        ? await compactCollaborationState(stored.state, compactOptions).catch((error: unknown) => {
            emit({
              type: 'room-compaction-failed',
              roomName,
              code: error instanceof CollaborationSchemaError ? error.code : 'error',
            });
            return null;
          })
        : null;
    const state = compacted ?? stored.state;
    // The check exported the room already, so a room with no export, or with the export of
    // another state, gets a current one here. That covers a room stored before the server
    // used the extension, and a server that stopped between two exports. A compacted room
    // holds the same document, so the same export is its export. The export of a state that
    // waits for updates is partial, so the stored export stays as it is.
    const storedDigest = await sha256Hex(stored.state);
    lastDigest.set(roomName, storedDigest);
    const needsExport = !awaiting && stored.export?.stateDigest !== storedDigest;
    if (compacted || needsExport) {
      const saved = await saveRoom(
        store,
        roomName,
        { state, export: { docx, stateDigest: await sha256Hex(state) } },
        storedDigest
      );
      if (!saved) {
        emit({ type: 'room-store-conflict', roomName });
        throw refusal('room-upgrade-pending');
      }
    }
    Y.applyUpdate(payload.document, state);
  };

  const storeToStorage = async (
    store: CollaborationRoomStorage,
    payload: CollaborationServerStore,
    force = false
  ) => {
    // A later hook can edit the document and queue a save before it refuses the load.
    // Check that document before reading the current room's digest or lock.
    const accepted = loadResults.get(payload.document);
    if (accepted && !(await accepted)) return;
    const roomName = payload.documentName;
    // Storage holds a room that replaced this one. Its clients reconnect and load that room.
    if (superseded.has(roomName)) return;
    const replaces = lastDigest.get(roomName) ?? null;
    const state = Y.encodeStateAsUpdate(payload.document);
    // The state keeps an update that waits for missing predecessors, but an export would
    // hold only the applied part. Read in the same turn as the state.
    const awaiting = awaitingUpdates(payload.document);
    // Hocuspocus builds the payload when the room changes and may run the store later, so
    // `clientsCount` can be the count at the last edit. The document knows the count now.
    const connections =
      (payload.document as { getConnectionsCount?: () => number }).getConnectionsCount?.() ??
      payload.clientsCount;
    const unloading = connections === 0;
    const last = checkedAt.get(roomName);
    const recovering = !awaiting && waiting.has(roomName);
    const due =
      force ||
      unloading ||
      recovering ||
      last === undefined ||
      Date.now() - last >= exportIntervalMs;
    // A pending update can remove part of the applied document immediately.
    // Check that the state can reopen even during the interval between exports.
    if (!due && !awaiting) {
      unsaved.add(roomName);
      if (!(await saveRoom(store, roomName, { state, export: null }, replaces)))
        return conflict(roomName);
      unsaved.delete(roomName);
      staleExports.add(roomName);
      return;
    }
    let docx: Uint8Array | null = null;
    try {
      if (due) {
        forgetReader(roomName);
        if (awaiting || recovering) waiting.set(roomName, null);
        docx = readCollaborationDocument(payload.document);
        if (awaiting) checkedAt.set(roomName, Date.now());
      } else {
        // A state-only store must retain both the pending update and unrelated
        // typing. Reuse unchanged records, then check that the package can export.
        let reader = waiting.get(roomName);
        if (!reader?.appliesTo(payload.document)) {
          forgetReader(roomName);
          reader = pendingRoomCheck(payload.document);
          waiting.set(roomName, reader);
        }
        reader.validate();
      }
    } catch (error) {
      // A room that is still empty, or that two creators seeded, refuses to export. A load
      // refuses such a state too, so storing it would replace a room that loads with one
      // that never does. Storage keeps the last room that exported.
      emit({
        type: 'room-export-failed',
        roomName,
        code: error instanceof CollaborationSchemaError ? error.code : 'error',
      });
      if (awaiting || recovering) {
        // Keep the last readable state in storage. Block unload until the
        // missing update or a validated repair makes this room readable.
        forgetReader(roomName);
        waiting.set(roomName, null);
        unsaved.add(roomName);
        if (force) throw refusal('invalid-saved-room', error);
      }
      return;
    }
    unsaved.add(roomName);
    const stateDigest = await sha256Hex(state);
    // A duplicate delivery can start a transaction during the final save without
    // changing the bytes. Still publish a deferred export or the first recovered one.
    if (
      stateDigest === replaces &&
      (awaiting || (force && !recovering && !staleExports.has(roomName)))
    ) {
      unsaved.delete(roomName);
      return;
    }
    // A state that waits for updates keeps the stored export, of the last complete document.
    const stored = await saveRoom(
      store,
      roomName,
      { state, export: awaiting || !docx ? null : { docx, stateDigest } },
      replaces
    );
    if (!stored) return conflict(roomName);
    unsaved.delete(roomName);
    if (awaiting) {
      staleExports.add(roomName);
      return;
    }
    forgetReader(roomName);
    checkedAt.set(roomName, Date.now());
    staleExports.delete(roomName);
  };

  const storeRoom =
    storage &&
    orderedRoomStores(
      async (room, final) => {
        try {
          await storeToStorage(storage, room, final);
        } catch (error) {
          // Release the failed reader. The first complete store must still export.
          const name = room.documentName;
          if (waiting.get(name)) {
            forgetReader(name);
            waiting.set(name, null);
          }
          throw error;
        }
      },
      ({ documentName, document }) =>
        staleExports.has(documentName) ||
        unsaved.has(documentName) ||
        waiting.has(documentName) ||
        awaitingUpdates(document)
    );

  const finalStore = storeRoom && lastRoomStore(storeRoom);

  const backfillExports = async (): Promise<CollaborationBackfillResult> => {
    const result = { exported: 0, current: 0, skipped: 0, failed: 0 };
    if (!storage?.list) return result;
    for await (const roomName of storage.list()) {
      // An open room exports itself with each store.
      if (instance?.documents.has(roomName)) {
        result.skipped += 1;
        continue;
      }
      const stored = await storage.load(roomName);
      if (!stored) continue;
      let read;
      try {
        read = storedRoomNeed(stored.state);
      } catch {
        result.failed += 1;
        continue;
      }
      // A state that waits for updates has no complete export, even one whose digest matches.
      if (read.need !== 'current' || read.awaiting || holderElsewhere(stored)) {
        result.skipped += 1;
        continue;
      }
      const stateDigest = await sha256Hex(stored.state);
      if (stored.export?.stateDigest === stateDigest) {
        result.current += 1;
        continue;
      }
      let docx: Uint8Array;
      try {
        docx = checkStoredRoom(roomName, stored.state, true).docx;
      } catch {
        result.failed += 1;
        emit({ type: 'room-export-failed', roomName, code: 'invalid-saved-room' });
        continue;
      }
      // A participant can open the room during the check. That load gives it its export.
      if (instance?.documents.has(roomName)) {
        result.skipped += 1;
        continue;
      }
      const saved = await storage.save(
        roomName,
        { state: stored.state, export: { docx, stateDigest } },
        { replaces: stateDigest }
      );
      if (saved === false) {
        result.skipped += 1;
        continue;
      }
      result.exported += 1;
      emit({ type: 'room-export-backfilled', roomName });
      // One room for each turn of the event loop, so that open rooms keep their turns.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    return result;
  };

  let stoppingServer = false;
  const runDrain = async (
    drainOptions: { readonly timeoutMs?: number } = {}
  ): Promise<CollaborationDrainResult> => {
    const timeoutMs = drainOptions.timeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS;
    const rooms = instance ? [...instance.documents.entries()] : [];
    const pending = new Map<string, Set<string>>();
    let asked = 0;
    let unsupported = 0;
    for (const [name] of rooms) {
      const expected = new Set<string>();
      for (const [socket, capable] of socketsByRoom.get(name) ?? []) {
        if (capable) expected.add(socket);
        else unsupported += 1;
      }
      asked += expected.size;
      pending.set(name, expected);
    }
    let answered = 0;
    if (asked > 0) {
      const id = globalThis.crypto.randomUUID();
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, timeoutMs);
        draining = {
          id,
          answer(room, socket) {
            if (!pending.get(room)?.delete(socket)) return;
            answered += 1;
            if (answered < asked) return;
            clearTimeout(timer);
            resolve();
          },
        };
        for (const [, document] of rooms) document.broadcastStateless?.(drainMessage(id));
      });
      draining = null;
    }
    const result = {
      rooms: rooms.length,
      asked,
      answered,
      ...(unsupported ? { unsupported } : {}),
    };
    emit({ type: 'rooms-drained', ...result });
    return result;
  };

  let activeDrain: Promise<CollaborationDrainResult> | null = null;
  const drain: typeof runDrain = (options) =>
    (activeDrain ??= runDrain(options).finally(() => {
      draining = null;
      activeDrain = null;
    }));

  return {
    extensionName: 'docx-editor-collaboration',
    priority: EXTENSION_PRIORITY,
    async onAuthenticate(connection: CollaborationServerConnection): Promise<void> {
      // Storage holds a room that replaced the one this server has open. The room unloads
      // when its connections are gone, and the next request loads the stored room.
      if (stoppingServer || draining || superseded.has(connection.documentName))
        throw refusal('room-upgrade-pending');
      const format = readClientFormat(connection);
      try {
        assertCollaborationFormatCompatibility(format);
      } catch (error) {
        if (!(error instanceof CollaborationSchemaError)) throw error;
        // A client that holds the upgrade protocol learns which side is older, so that it
        // loads the current app or waits, without a person.
        const reason = formatRefusalOf(
          format,
          COLLABORATION_FORMAT_VERSION,
          isCapable(connection.requestParameters)
        );
        const failure = refusal(reason, error);
        // Hocuspocus logs message and sends only the stable reason to the participant.
        failure.message = formatDiagnostic(format, COLLABORATION_FORMAT_VERSION, reason);
        throw failure;
      }
    },
    async onLoadDocument(payload: CollaborationServerLoad): Promise<void> {
      // First, before any update reaches it, so the server never writes a change of its own.
      prepareCollaborationServerDocument(payload.document);
      if (!storage) return;
      // Another extension or the host can register hooks later in onConfigure.
      finalStore?.configure(instance);
      // Claim before reading. Otherwise a competing load can upgrade the same snapshot.
      const name = payload.documentName;
      await takeHold(storage, name);
      roomNames.set(payload.document, name);
      try {
        await loadFromStorage(storage, payload);
        if (superseded.has(name) || (held.get(name)?.until ?? Infinity) <= Date.now())
          throw refusal('room-upgrade-pending');
        trackLoadResult(name, payload.document);
      } catch (error) {
        loadResults.set(payload.document, Promise.resolve(false));
        void discardRoom(name);
        throw error;
      }
    },
    async afterLoadDocument(payload: CollaborationServerLoad): Promise<void> {
      // Hocuspocus holds back a small update until its next turn, and then sends it to every
      // connection, which by then includes the first participant. That participant would
      // receive the loaded room twice: once here and once in its own sync.
      (payload.document as { flush?: () => void }).flush?.();
    },
    async beforeHandleMessage(payload: CollaborationRoomGatePayload): Promise<void> {
      const name = roomNames.get(payload.document);
      if (
        name !== undefined &&
        (superseded.has(name) || (held.get(name)?.until ?? Infinity) <= Date.now())
      ) {
        conflict(name);
        throw refusal('room-upgrade-pending');
      }
      checkCollaborationRoomGeneration(payload);
    },
    async beforeUnloadDocument(payload: CollaborationServerStore): Promise<void> {
      // Hocuspocus unloads a room with no store when nothing changed since the last one. If
      // that store wrote no export, the room would rest with a stale export. If that store
      // failed in storage, the room's edits would be lost. An error here keeps the room in
      // memory: Hocuspocus stops the unload. An update that waits for missing predecessors
      // changes no content, so it starts no store: without this store, the unload drops it.
      await finalStore?.unload(payload);
    },
    async afterUnloadDocument(payload: { readonly documentName: string }): Promise<void> {
      await discardRoom(payload.documentName);
    },
    async onConfigure(payload: { readonly instance: CollaborationServerInstance }): Promise<void> {
      instance = payload.instance;
      finalStore?.configure(instance);
      if (storage?.list && options.backfillExports !== false) {
        const timer = setTimeout(() => {
          void backfillExports().catch(() => {
            // The pass is an optimization. A room without an export gets one when it loads.
          });
        }, 0);
        (timer as { unref?: () => void }).unref?.();
      }
    },
    async onListen(payload: { readonly instance: CollaborationServerInstance }): Promise<void> {
      // Hocuspocus closes sockets on shutdown. Request confirmations first. Shutdown
      // still proceeds on timeout, so the host must check the drain before upgrading.
      const server = payload.instance.server;
      if (!server || options.drainOnStop === false || drainsOnStop.has(server)) return;
      drainsOnStop.add(server);
      const destroy = server.destroy.bind(server);
      let stopping: Promise<void> | null = null;
      server.destroy = () => {
        stoppingServer = true;
        return (stopping ??= drain().then(destroy, destroy));
      };
    },
    async connected(payload: CollaborationServerSocket): Promise<void> {
      const sockets = socketsByRoom.get(payload.documentName) ?? new Map<string, boolean>();
      sockets.set(payload.socketId, isCapable(payload.requestParameters));
      socketsByRoom.set(payload.documentName, sockets);
    },
    async onDisconnect(payload: CollaborationServerSocket): Promise<void> {
      // Check before the host selects its unload hooks for this disconnect.
      finalStore?.configure(instance);
      const sockets = socketsByRoom.get(payload.documentName);
      sockets?.delete(payload.socketId);
      if (sockets?.size === 0) socketsByRoom.delete(payload.documentName);
    },
    async onStateless({ documentName, connection, payload }): Promise<void> {
      if (connection && draining && drainedIdOf(payload) === draining.id) {
        draining.answer(documentName, connection.socketId);
      }
    },
    async onDestroy(): Promise<void> {
      stopHolds();
    },
    drain,
    backfillExports,
    ...(storeRoom
      ? {
          async onStoreDocument(payload: CollaborationServerStore): Promise<void> {
            await storeRoom(payload);
          },
        }
      : {}),
  };
}
