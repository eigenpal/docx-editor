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
 * With `storage`, the extension also loads and stores the room. Each store keeps a `.docx`
 * export beside the room state, with a digest of the state it was exported from. Every
 * build reads a `.docx`, so a later build with another collaboration format creates the
 * room again from that export when it loads the room, and checks the result against it.
 */
import * as Y from 'yjs';
import { readCollaborationDocument } from './document-read.ts';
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
import { collaborationMigrationNeed, migrateCollaborationRoom } from './room-migration.ts';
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
 * The extension runs before your other extensions and your own hooks:
 *
 * - `onAuthenticate` refuses a client whose collaboration format differs from this
 *   build's, with `collaboration-format-mismatch`, before any sync. Authenticate the
 *   connection in your own `onAuthenticate`, which still runs.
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
 * - Each store writes the room state and a `.docx` export of it.
 * - A stored room with no export, or with the export of another state, gets a current
 *   export when the server loads it.
 *
 * Do not load or store the room in your own hooks when you pass `storage`.
 *
 * The upgraded room is checked against the export, not against the earlier state, which
 * this build cannot read. The digest is the only link between the two: store each export
 * with the digest it came with, and never one without the other.
 *
 * One process must hold a room at a time while rooms upgrade. If two servers load one
 * earlier-format room at once, each creates its own room, and the later store replaces the
 * other. Stop the servers of the earlier build before the servers of this build start.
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
  /** When each open room was last exported, for `exportIntervalMs`. */
  const exportedAt = new Map<string, number>();
  /** Open rooms whose last store wrote no export. */
  const staleExports = new Set<string>();
  /** Open rooms whose last store failed in storage. Hocuspocus does not try such a store again. */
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
  /** The sockets of each room that hold the upgrade protocol. */
  const capable = new Map<string, Set<string>>();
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
    exportedAt.delete(name);
    staleExports.delete(name);
    unsaved.delete(name);
    lastDigest.delete(name);
    capable.delete(name);
    superseded.delete(name);
    return releaseHold(name);
  };

  // The host skips afterUnloadDocument if a later load hook fails. Observe the
  // full load here, but only wait in the save path. The load awaits our hook.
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
    await store.backUp?.(roomName, stored.state);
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
      from: migrated.report.from,
      to: migrated.report.to,
      hidden: migrated.report.hidden,
      hiddenAt: migrated.report.hiddenAt,
    });
    return migrated.state;
  };

  /**
   * Refuse saved state that is not a complete room of this build's format. Returns the
   * room's `.docx` export, which is the proof that the room forms a document.
   */
  const checkStoredRoom = (roomName: string, state: Uint8Array, quiet = false): Uint8Array => {
    const candidate = new Y.Doc();
    try {
      prepareCollaborationServerDocument(candidate);
      Y.applyUpdate(candidate, state);
      assertCollaborationFormatCompatibility(readCollaborationFormatVersion(candidate));
      return readCollaborationDocument(candidate);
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
      const docx = checkStoredRoom(roomName, created);
      // Hocuspocus does not store state applied during a load, so a restart before the
      // first edit would create the room a second time. The export goes with it: a room
      // that nobody edits is never stored again, and must still upgrade.
      const saved = await saveRoom(
        store,
        roomName,
        { state: created, export: { docx, stateDigest: await sha256Hex(created) } },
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
    const docx = checkStoredRoom(roomName, stored.state);
    // The room loads as it was stored when a compaction fails: the check above passed.
    const compacted = compactOptions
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
    // holds the same document, so the same export is its export.
    const storedDigest = await sha256Hex(stored.state);
    lastDigest.set(roomName, storedDigest);
    const current = stored.export !== null && stored.export.stateDigest === storedDigest;
    if (compacted || !current) {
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
    // Hocuspocus builds the payload when the room changes and may run the store later, so
    // `clientsCount` can be the count at the last edit. The document knows the count now.
    const connections =
      (payload.document as { getConnectionsCount?: () => number }).getConnectionsCount?.() ??
      payload.clientsCount;
    const unloading = connections === 0;
    const last = exportedAt.get(roomName);
    const due = force || unloading || last === undefined || Date.now() - last >= exportIntervalMs;
    if (!due) {
      unsaved.add(roomName);
      if (!(await saveRoom(store, roomName, { state, export: null }, replaces)))
        return conflict(roomName);
      unsaved.delete(roomName);
      staleExports.add(roomName);
      return;
    }
    let docx: Uint8Array;
    try {
      docx = readCollaborationDocument(payload.document);
    } catch (error) {
      // A room that is still empty, or that two creators seeded, refuses to export. A load
      // refuses such a state too, so storing it would replace a room that loads with one
      // that never does. Storage keeps the last room that exported.
      emit({
        type: 'room-export-failed',
        roomName,
        code: error instanceof CollaborationSchemaError ? error.code : 'error',
      });
      return;
    }
    unsaved.add(roomName);
    const stored = await saveRoom(
      store,
      roomName,
      { state, export: { docx, stateDigest: await sha256Hex(state) } },
      replaces
    );
    if (!stored) return conflict(roomName);
    unsaved.delete(roomName);
    exportedAt.set(roomName, Date.now());
    staleExports.delete(roomName);
  };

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
      let need;
      try {
        need = collaborationMigrationNeed(stored.state);
      } catch {
        result.failed += 1;
        continue;
      }
      if (need !== 'current' || holderElsewhere(stored)) {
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
        docx = checkStoredRoom(roomName, stored.state, true);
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
    const pending = new Map(rooms.map(([name]) => [name, new Set(capable.get(name))]));
    let asked = 0;
    for (const sockets of pending.values()) asked += sockets.size;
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
    const result = { rooms: rooms.length, asked, answered: Math.min(answered, asked) };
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
      // memory: Hocuspocus stops the unload.
      const roomName = payload.documentName;
      if (storage && (staleExports.has(roomName) || unsaved.has(roomName))) {
        await storeToStorage(storage, payload, true);
      }
    },
    async afterUnloadDocument(payload: { readonly documentName: string }): Promise<void> {
      await discardRoom(payload.documentName);
    },
    async onConfigure(payload: { readonly instance: CollaborationServerInstance }): Promise<void> {
      instance = payload.instance;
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
      // The Hocuspocus `Server` stops on a signal with no hook before it closes its
      // connections. Its `destroy` drains first, so a deployment that stops the server as it
      // always did loses no edit of a connected client.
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
      if (!isCapable(payload.requestParameters)) return;
      const sockets = capable.get(payload.documentName) ?? new Set<string>();
      sockets.add(payload.socketId);
      capable.set(payload.documentName, sockets);
    },
    async onDisconnect(payload: CollaborationServerSocket): Promise<void> {
      capable.get(payload.documentName)?.delete(payload.socketId);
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
    ...(storage
      ? {
          async onStoreDocument(payload: CollaborationServerStore): Promise<void> {
            await storeToStorage(storage, payload);
          },
        }
      : {}),
  };
}
