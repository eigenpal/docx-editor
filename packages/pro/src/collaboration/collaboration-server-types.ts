/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The types of `collaborationServerExtension`: the storage contract, the options, the events,
 * and the Hocuspocus payloads as far as the extension reads them.
 */
import type * as Y from 'yjs';
import type {
  CollaborationRoomGatePayload,
  CompactCollaborationStateOptions,
} from './room-generation.ts';
import type {
  CollaborationMigrationCheck,
  CollaborationMigrationPosition,
} from './room-migration.ts';

/** A `.docx` export of a room, with the state it was exported from. @public */
export interface CollaborationRoomExport {
  /** The room's document as a `.docx` file. */
  readonly docx: Uint8Array;
  /** The SHA-256 of the room state that `docx` was exported from, in lowercase hex. */
  readonly stateDigest: string;
}

/**
 * The server that holds a room open, as storage records it. A server of a later format does
 * not upgrade a room while another server holds it: that server can still accept edits, and
 * the upgrade would not contain them.
 *
 * @public
 */
export interface CollaborationRoomHolder {
  /** The server's ID, unique for each server process. */
  readonly serverId: string;
  /** The collaboration format of that server. */
  readonly format: string;
  /** When the hold ends unless the server renews it, in milliseconds since the epoch. */
  readonly until: number;
}

/**
 * The condition of a conditional `save`. `replaces` is the SHA-256, in lowercase hex, of the
 * state that this server last read or stored for the room, or `null` when storage held no
 * room. Storage that holds another state must not write, and returns `false`.
 *
 * @public
 */
export interface CollaborationRoomSaveCondition {
  readonly replaces: string | null;
  /** With room holds, refuse the save unless this server still owns a live hold. */
  readonly serverId?: string;
}

/** A room as storage holds it. @public */
export interface StoredCollaborationRoom {
  /** The room state: one Yjs update. */
  readonly state: Uint8Array;
  /**
   * In `save`, the export of `state`, or `null` to keep the previous export and digest.
   * In `load`, the last stored export, or `null` if none exists. It can describe an
   * earlier state. Check for pending updates even when the digest matches.
   */
  readonly export: CollaborationRoomExport | null;
  /** In `load`, the holder that `hold` last recorded, or `null`. Not used in `save`. */
  readonly holder?: CollaborationRoomHolder | null;
}

/**
 * Where `collaborationServerExtension` keeps rooms. Implement it over your database or object
 * storage.
 *
 * Write `state` and `export` in one atomic operation where storage allows. If it does not,
 * write the state first, and the export and its digest together. An upgrade requires
 * a complete room and a matching digest. A same-format load can replace a stale
 * export once the room is complete.
 *
 * @public
 */
export interface CollaborationRoomStorage {
  /** The stored room, or `null` when storage holds no room of this name. */
  load(roomName: string): Promise<StoredCollaborationRoom | null> | StoredCollaborationRoom | null;
  /**
   * Store the room. When `room.export` is `null`, keep the stored export.
   *
   * The extension passes `condition` with every store. Storage that can compare returns
   * `false` and writes nothing when the stored state is not `condition.replaces`. The server
   * then stops serving its copy of the room, so an earlier server never replaces a room that
   * a later server upgraded. Storage that ignores `condition` keeps the earlier behavior.
   */
  save(
    roomName: string,
    room: StoredCollaborationRoom,
    condition?: CollaborationRoomSaveCondition
  ): Promise<void | boolean> | void | boolean;
  /**
   * Record which server holds the room open, or `null` when it lets go. `load` returns the
   * record as `holder`. Write only this field: the state and the export stay as they are.
   * Compare and write atomically, including for rooms without state yet. For acquisition
   * (`owner` is null), require no live holder. For renewal and release, require a live
   * hold by `owner`. Return false on conflict. Save must check the owner in the same transaction
   * as the state digest. Without these checks, stop the old servers before starting new ones.
   * Resolve or reject only when the storage operation can no longer change the lock.
   * A client timeout alone cannot prevent a delayed write from changing a later lock.
   */
  hold?(
    roomName: string,
    holder: CollaborationRoomHolder | null,
    owner?: string | null
  ): Promise<void | boolean> | void | boolean;
  /**
   * The names of all stored rooms. The server uses these names to refresh missing
   * or stale exports of complete rooms in its format. It skips rooms that wait for
   * updates. Implement this only together with the `save` condition.
   */
  list?(): AsyncIterable<string> | Iterable<string>;
  /**
   * Keep the state of an earlier format before an upgraded room replaces it. Called once
   * for each upgrade, before `save`. An error from it stops the upgrade and leaves the
   * stored room as it is. Without this method, the earlier state is not kept.
   */
  backUp?(roomName: string, state: Uint8Array): Promise<void> | void;
}

/**
 * Why the server did not upgrade a saved room of an earlier format.
 *
 * - `disabled`: `upgradeOnLoad` is `false`.
 * - `no-export`: storage holds no export of the room.
 * - `stale-export`: the export was made from another state than the stored one.
 * - `too-large`: the state is larger than `maxUpgradeStateBytes`.
 * - `check-failed`: the upgraded room differs from the export.
 * - `error`: a read or backup failed. A failed backup sets `code` to `backup-failed`.
 *
 * @public
 */
export type CollaborationRoomUpgradeRefusal =
  'disabled' | 'no-export' | 'stale-export' | 'too-large' | 'check-failed' | 'error';

/** Something the collaboration server did to a room, for logs and metrics. @public */
export type CollaborationServerEvent =
  | {
      /** The server upgraded a saved room to this build's format and stored it. */
      readonly type: 'room-upgraded';
      readonly roomName: string;
      /** Whether the adapter completed `backUp`. External backups are outside this check. */
      readonly backup?: 'completed' | 'not-configured';
      /** The earlier format, or `unversioned`. */
      readonly from: string;
      /** This build's format. */
      readonly to: string;
      /** Paragraphs the editor can neither show nor edit in the upgraded room. */
      readonly hidden: number;
      /** Where the first such paragraphs are, at most 20. */
      readonly hiddenAt: readonly CollaborationMigrationPosition[];
    }
  | {
      /**
       * The server left a saved room of an earlier format as it is, and refused the load.
       * Clients get `saved-room-unavailable`.
       */
      readonly type: 'room-upgrade-refused';
      readonly roomName: string;
      readonly reason: CollaborationRoomUpgradeRefusal;
      /** The failure code, for `error`. */
      readonly code?: string;
      /** The checks that failed, for `check-failed`. */
      readonly failed?: readonly CollaborationMigrationCheck[];
      /** The XML parts that differ, for `check-failed`. */
      readonly changedParts?: readonly string[];
      /** Where the first paragraphs differ, for `check-failed`. Positions, never text. */
      readonly differencesAt?: readonly CollaborationMigrationPosition[];
    }
  | {
      /**
       * The server refused to load a saved room, and left it as it is. `code` is
       * `collaboration-format-mismatch` for a room that a later release wrote, and
       * `invalid-saved-room` for state that forms no document.
       */
      readonly type: 'room-load-refused';
      readonly roomName: string;
      readonly code: string;
    }
  | {
      /** A compaction on load failed. The room loaded as it was stored. */
      readonly type: 'room-compaction-failed';
      readonly roomName: string;
      readonly code: string;
    }
  | {
      /**
       * Another server holds the room, or this server still has a pending lock operation.
       * Clients get `room-upgrade-pending` and try again.
       */
      readonly type: 'room-upgrade-deferred';
      readonly roomName: string;
      /** The lock owner. This server's ID indicates a pending renewal or release. */
      readonly heldBy: string;
    }
  | {
      /**
       * Storage holds another state than the one this server last read, so the store wrote
       * nothing. The server closed the room's connections; clients reconnect and load the
       * stored room.
       */
      readonly type: 'room-store-conflict';
      readonly roomName: string;
    }
  | {
      /** The background pass gave a stored room a current `.docx` export. */
      readonly type: 'room-export-backfilled';
      readonly roomName: string;
    }
  | {
      /** A drain ended. Compare answered with asked to detect a timeout. */
      readonly type: 'rooms-drained';
      /** Open rooms when the drain started. */
      readonly rooms: number;
      /** Connections that hold the upgrade protocol, and how many of them answered. */
      readonly asked: number;
      readonly answered: number;
      /** Room connections without the drain protocol, excluded from `asked`. Omitted when zero. */
      readonly unsupported?: number;
    }
  | {
      /**
       * The server could not export the document. This attempt left the stored
       * state and export unchanged. A failed live save of a seeded document
       * blocks unload until a retry succeeds, even before its first write.
       * A background export can also fail without a live document.
       */
      readonly type: 'room-export-failed';
      readonly roomName: string;
      readonly code: string;
    };

/** What a new room starts from. @public */
export interface CreateCollaborationRoomRequest {
  /** The room's name on the server. */
  readonly roomName: string;
  /** The context that `onAuthenticate` returned for the connection that opens the room. */
  readonly context: unknown;
}

/** Options for {@link collaborationServerExtension}. @public */
export interface CollaborationServerOptions {
  /**
   * The server loads, checks, and saves rooms here. It supplies a `.docx` export
   * only for complete rooms. Keep the last export when a save supplies none.
   * Without storage, load and store the room in your own hooks.
   */
  readonly storage?: CollaborationRoomStorage;
  /**
   * The state of a room that storage does not hold, such as the result of
   * `createCollaborationState`. The server stores it before anyone syncs. Return `null` to
   * leave the room empty, for its first participant to seed. Throw to refuse the room. Used
   * only with `storage`.
   */
  readonly createRoom?: (
    request: CreateCollaborationRoomRequest
  ) => Promise<Uint8Array | null> | Uint8Array | null;
  /**
   * Upgrade a saved room of an earlier collaboration format when the server loads it, from
   * its stored export. Default `true`. With `false`, the server refuses such a room.
   */
  readonly upgradeOnLoad?: boolean;
  /**
   * The largest saved state, in bytes, that the server upgrades while it loads the room.
   * Default 64 MiB. The upgrade runs on the server's thread, so every room on the process
   * waits for it: on a laptop, 0.9 seconds for a 75 KB document (3.5 MB of state) and
   * 13 seconds for a 521-page document (38 MB). A larger room is refused with `too-large`;
   * upgrade it in a job with `migrateCollaborationRoom`. Lower the value to keep long
   * upgrades off the server.
   */
  readonly maxUpgradeStateBytes?: number;
  /**
   * Compact a stored room when the server loads it, with `compactCollaborationState`, and
   * store the result. Skip rooms that wait for updates. Default `false`. `true` compacts a room when that halves it and saves at
   * least 1 MiB. Pass options to set the gain that makes a compaction worth it. A compacted
   * room is a new generation: a replica of the room before it is refused with
   * `room-generation-changed`, and rejoins.
   */
  readonly compactOnLoad?: boolean | CompactCollaborationStateOptions;
  /**
   * The interval in milliseconds between routine exports while people are connected.
   * Default 0 publishes each complete save. All stores check whether the applied
   * state can export. The server always checks the last store on unload.
   *
   * Inside the interval the server saves valid state and keeps the previous export.
   * Unload or a same-format load refreshes a stale export of a complete room.
   * A later format refuses a stale export. Validation runs on the server thread.
   * Unchanged records can be reused for typing in the main document. Reader
   * eviction and large rooms can require a full check even inside the interval.
   *
   * While Yjs waits for missing updates, the server checks the applied package and
   * keeps the previous export. This can last indefinitely. Each new pending
   * insertion, paragraph split, or header edit can require another full read,
   * even inside the interval. The last store and the unload check can each
   * read the full room, even when the second check writes nothing.
   * The first store after recovery checks and exports the complete room even
   * inside the interval.
   */
  readonly exportIntervalMs?: number;
  /**
   * The collaboration format a connecting client names. The default reads the
   * `collaborationFormat` query parameter, which the provider hooks and
   * `createHocuspocusCollaboration` send. Replace it to read the format from your own
   * token. The claim prevents accidental mixed rooms; it does not authenticate a client.
   */
  readonly readClientFormat?: (connection: CollaborationServerConnection) => unknown;
  /**
   * This server's ID in a room hold. Default: a random ID for each extension. Give each
   * server process its own.
   */
  readonly serverId?: string;
  /**
   * How long a room hold lasts without renewal, in milliseconds. Default 30000. The server
   * renews the hold of each open room three times in that period, and releases it when the
   * room unloads. After a crash, a server of a later format waits this long before it
   * upgrades the room. Used only when storage has `hold`.
   */
  readonly holdMs?: number;
  /**
   * Drain before the Hocuspocus `Server` stops, on a signal or on `destroy()`. Default
   * `true`. A server that runs Hocuspocus without its `Server` calls `drain()` itself.
   */
  readonly drainOnStop?: boolean;
  /**
   * Refresh missing or stale exports of complete rooms in the background at startup.
   * Rooms that wait for updates keep their previous export, if any.
   * Default `true`. Used only when storage has `list`.
   */
  readonly backfillExports?: boolean;
  /** Called for each event. Errors it throws are ignored. Events hold no document text. */
  readonly onEvent?: (event: CollaborationServerEvent) => void;
}

/** What a drain did. @public */
export interface CollaborationDrainResult {
  /** Open rooms when the drain started. */
  readonly rooms: number;
  /** Connections that hold the upgrade protocol. */
  readonly asked: number;
  /** How many of them answered that the server holds their edits. */
  readonly answered: number;
  /** Room connections without the drain protocol, excluded from `asked`. Omitted when zero. */
  readonly unsupported?: number;
}

/** What an export backfill pass did. @public */
export interface CollaborationBackfillResult {
  /** Rooms that got an export. */
  readonly exported: number;
  /** Rooms whose export was current already. */
  readonly current: number;
  /**
   * Rooms left alone: open, held by another server, of another format, or waiting for
   * updates that their state does not hold.
   */
  readonly skipped: number;
  /** Rooms that do not form a document. */
  readonly failed: number;
}

/** What the server knows about a connecting client in `onAuthenticate`. @public */
export interface CollaborationServerConnection {
  /** The room the client asks for. */
  readonly documentName: string;
  /** The token the provider sent. */
  readonly token: string;
  /** The query parameters of the connection URL. */
  readonly requestParameters: URLSearchParams;
}

/** The Hocuspocus instance, as far as the extension reads it. @public */
export interface CollaborationServerInstance {
  /** The open rooms by name. */
  readonly documents: ReadonlyMap<
    string,
    Y.Doc & {
      broadcastStateless?(payload: string): void;
      getConnections?(): readonly {
        readonly webSocket?: { close(code?: number, reason?: string): void };
      }[];
    }
  >;
  /** The Hocuspocus `Server` that listens for this instance, when one does. */
  readonly server?: { destroy(): Promise<void> };
}

/** What Hocuspocus passes to `onLoadDocument`, as far as the extension reads it. @public */
export interface CollaborationServerLoad {
  /** The room's name on the server. */
  readonly documentName: string;
  /** The room's server-side `Y.Doc`, still empty. */
  readonly document: Y.Doc;
  /** The context that `onAuthenticate` returned for the connection that opens the room. */
  readonly context: unknown;
  /** The query parameters of the connection that opens the room. */
  readonly requestParameters?: URLSearchParams;
}

/** What Hocuspocus passes to `onStoreDocument`, as far as the extension reads it. @public */
export interface CollaborationServerStore {
  /** The room's name on the server. */
  readonly documentName: string;
  /** The room's server-side `Y.Doc`. */
  readonly document: Y.Doc;
  /** Connections to the room when Hocuspocus built the payload. */
  readonly clientsCount?: number;
}

/**
 * The Hocuspocus extension that {@link collaborationServerExtension} returns. Pass it in the
 * `extensions` of your server configuration.
 *
 * @public
 */
export interface CollaborationServerExtension {
  /** The extension's name in Hocuspocus. */
  readonly extensionName: string;
  /** High, so admission and load checks run before your other hooks. */
  readonly priority: number;
  /** Refuses a client of another collaboration format. */
  onAuthenticate(connection: CollaborationServerConnection): Promise<void>;
  /** Prepares the room document and, with `storage`, loads the room. */
  onLoadDocument(payload: CollaborationServerLoad): Promise<void>;
  /** Sends the loaded room to nobody, so the first participant receives it once. */
  afterLoadDocument(payload: CollaborationServerLoad): Promise<void>;
  /** Refuses a replica of an earlier room generation. */
  beforeHandleMessage(payload: CollaborationRoomGatePayload): Promise<void>;
  /** Arranges the final save after configured unload hooks. A direct caller must run this last. */
  beforeUnloadDocument(payload: CollaborationServerStore): Promise<void>;
  /** Forgets when the room was last exported. */
  afterUnloadDocument(payload: { readonly documentName: string }): Promise<void>;
  /**
   * Saves state with `storage`. Deferred exports and missing updates leave the
   * previous export in place.
   */
  onStoreDocument?(payload: CollaborationServerStore): Promise<void>;
  /** Keeps the server instance and starts the export backfill when enabled. */
  onConfigure(payload: { readonly instance: CollaborationServerInstance }): Promise<void>;
  /** Makes the Hocuspocus `Server` drain before it stops. */
  onListen(payload: { readonly instance: CollaborationServerInstance }): Promise<void>;
  /** Records whether this connection supports the upgrade protocol. */
  connected(payload: CollaborationServerSocket): Promise<void>;
  /** Forgets the connection. */
  onDisconnect(payload: CollaborationServerSocket): Promise<void>;
  /** Reads a client's answer to a drain. */
  onStateless(payload: {
    readonly connection?: { readonly socketId: string };
    readonly documentName: string;
    readonly payload: string;
  }): Promise<void>;
  /** Stops hold renewal and closes validation readers. Queued saves can still finish. */
  onDestroy(): Promise<void>;
  /**
   * Ask connected clients to stop editing and send pending edits. Wait for compatible
   * clients to answer or for `timeoutMs` to pass (default 2000). Check `unsupported`,
   * compare `answered` with `asked`, and flush pending stores before switching formats.
   * A drained client waits for a server to accept it again. The Hocuspocus `Server`
   * drains automatically and stops even on timeout. Call this before closing connections
   * when you manage shutdown yourself.
   */
  drain(options?: { readonly timeoutMs?: number }): Promise<CollaborationDrainResult>;
  /**
   * Refresh missing or stale exports of complete rooms in this format. The result
   * counts rooms waiting for updates in `skipped`, even when their digest matches.
   * Runs at startup by default with `list`. Resolves with zero counts without `list`.
   */
  backfillExports(): Promise<CollaborationBackfillResult>;
}

/** One connection, as far as the extension reads it. @public */
export interface CollaborationServerSocket {
  readonly documentName: string;
  readonly socketId: string;
  readonly requestParameters: URLSearchParams;
}
