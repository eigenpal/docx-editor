// Single-host room storage. Every process must open the same local SQLite file.
// Keep database calls synchronous inside a transaction. No network or DOCX work runs there.
import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import { DatabaseSync } from 'node:sqlite';
import type {
  CollaborationRoomStorage,
  CollaborationServerSocket,
} from '@docx-editor.dev/pro/collaboration';

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export function openSqliteRooms(
  filename: string,
  serverId: string,
  format: string,
  recovering = false
) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS rooms (
      name TEXT PRIMARY KEY, state BLOB, hash TEXT, docx BLOB, digest TEXT, previous BLOB,
      owner TEXT, format TEXT, expiry INTEGER
    ) STRICT;
    CREATE TABLE IF NOT EXISTS replicas (
      room TEXT, replica TEXT, socket TEXT, owner TEXT, format TEXT, ready INTEGER,
      PRIMARY KEY(room, replica)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS replicas_by_format ON replicas(format, room);
  `);
  function transaction<T>(run: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = run();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  const known = (name: string) =>
    !!db.prepare('SELECT 1 FROM rooms WHERE name=? AND state IS NOT NULL').get(name);
  const storage: CollaborationRoomStorage = {
    load(name) {
      const row = db
        .prepare('SELECT state,docx,digest,owner,format,expiry FROM rooms WHERE name=?')
        .get(name);
      if (!row?.state) return null;
      return {
        state: row.state as Uint8Array,
        export:
          row.docx && row.digest
            ? { docx: row.docx as Uint8Array, stateDigest: String(row.digest) }
            : null,
        holder: row.owner
          ? { serverId: String(row.owner), format: String(row.format), until: Number(row.expiry) }
          : null,
      };
    },
    hold(name, holder, owner) {
      return transaction(() => {
        const now = Date.now();
        if (
          owner === undefined ||
          (holder &&
            (holder.serverId !== serverId || holder.format !== format || holder.until <= now))
        )
          return false;
        if (owner === null) {
          if (!holder) return false;
          // A different format must never load a room with outstanding crash recovery.
          if (
            db
              .prepare('SELECT 1 FROM replicas WHERE room=? AND format<>? LIMIT 1')
              .get(name, format)
          )
            return false;
          return (
            db
              .prepare(
                `INSERT INTO rooms(name,owner,format,expiry) VALUES (?,?,?,?)
            ON CONFLICT(name) DO UPDATE SET owner=excluded.owner,format=excluded.format,expiry=excluded.expiry
            WHERE rooms.owner IS NULL OR rooms.expiry<=?`
              )
              .run(name, serverId, format, holder.until, now).changes === 1
          );
        }
        if (owner !== serverId) return false;
        if (holder)
          return (
            db
              .prepare('UPDATE rooms SET expiry=? WHERE name=? AND owner=? AND expiry>?')
              .run(holder.until, name, owner, now).changes === 1
          );
        return (
          db
            .prepare(
              'UPDATE rooms SET owner=NULL,format=NULL,expiry=NULL WHERE name=? AND owner=? AND expiry>?'
            )
            .run(name, owner, now).changes === 1
        );
      });
    },
    save(name, room, condition) {
      const hash = digest(room.state);
      if (room.export && room.export.stateDigest !== hash)
        throw new Error('Export digest mismatch');
      return transaction(() => {
        const row = db.prepare('SELECT hash,owner,expiry FROM rooms WHERE name=?').get(name);
        if (condition && (row?.hash ?? null) !== condition.replaces) return false;
        if (condition?.serverId !== undefined) {
          if (
            condition.serverId !== serverId ||
            row?.owner !== serverId ||
            Number(row.expiry) <= Date.now()
          )
            return false;
        } else {
          if (row?.owner && Number(row.expiry) > Date.now()) return false;
          // Only export backfill can save conditionally without a room hold.
          // Older SDK versions omit the condition and require a coordinated stop.
          if (condition && (hash !== condition.replaces || !room.export)) return false;
        }
        db.prepare(
          `INSERT INTO rooms(name,state,hash,docx,digest) VALUES (?,?,?,?,?)
          ON CONFLICT(name) DO UPDATE SET state=excluded.state,hash=excluded.hash,
            docx=coalesce(excluded.docx,rooms.docx),digest=coalesce(excluded.digest,rooms.digest)`
        ).run(name, room.state, hash, room.export?.docx ?? null, room.export?.stateDigest ?? null);
        return true;
      });
    },
    backUp(name, state) {
      const hash = digest(state);
      transaction(() => {
        const saved = db
          .prepare(
            'UPDATE rooms SET previous=state WHERE name=? AND hash=? AND owner=? AND expiry>?'
          )
          .run(name, hash, serverId, Date.now());
        if (saved.changes !== 1) throw new Error('Room changed before backup');
      });
    },
    list() {
      return db
        .prepare('SELECT name FROM rooms WHERE state IS NOT NULL')
        .all()
        .map((row) => String(row.name));
    },
  };
  // A replica ID lasts for one provider lifetime. It correlates reconnects only.
  // The host must authenticate and authorize each connection independently.
  // Keep the last socket until the export matches the unloaded document. In recovery,
  // keep every socket until all rooms pass verification after the drain.
  const verified = new Set<string>();
  const presence = {
    // During recovery only the original providers may join. A new tab cannot
    // complete the outstanding sync for a provider that never came back.
    // Refuse during authentication while the old lease is live. This gives the
    // provider a retry code before Hocuspocus starts document synchronization.
    async onAuthenticate({
      documentName,
      requestParameters,
    }: {
      documentName: string;
      requestParameters: URLSearchParams;
    }) {
      if (!recovering) return;
      const id = requestParameters.get('collaborationReplica');
      if (
        !id ||
        !db
          .prepare(
            `SELECT 1 FROM replicas AS p JOIN rooms AS r ON r.name=p.room
            WHERE p.room=? AND p.replica=? AND p.format=?
              AND (r.owner IS NULL OR r.owner=? OR r.expiry<=?)`
          )
          .get(documentName, id, format, serverId, Date.now())
      ) {
        throw Object.assign(new Error('room-upgrade-pending'), { reason: 'room-upgrade-pending' });
      }
    },
    async beforeUnloadDocument({
      documentName,
      document,
    }: {
      documentName: string;
      document: Y.Doc;
    }) {
      const hash = digest(Y.encodeStateAsUpdate(document));
      if (
        db
          .prepare(
            'SELECT 1 FROM rooms WHERE name=? AND hash=? AND digest=? AND owner=? AND expiry>?'
          )
          .get(documentName, hash, hash, serverId, Date.now())
      ) {
        if (recovering) verified.add(documentName);
        else
          db.prepare('DELETE FROM replicas WHERE room=? AND owner=? AND ready=2').run(
            documentName,
            serverId
          );
      }
    },
    async connected({
      documentName,
      socketId,
      requestParameters,
      connection,
    }: CollaborationServerSocket & { connection: { sendStateless(payload: string): void } }) {
      verified.delete(documentName);
      const id = requestParameters.get('collaborationReplica');
      if (!id || !/^[a-f0-9-]{36}$/.test(id)) return;
      db.prepare(
        `INSERT INTO replicas(room,replica,socket,owner,format,ready)
        SELECT ?,?,?,?,?,0 FROM rooms WHERE name=? AND owner=? AND expiry>?
        ON CONFLICT(room,replica) DO UPDATE SET socket=excluded.socket,owner=excluded.owner,ready=0`
      ).run(documentName, id, socketId, serverId, format, documentName, serverId, Date.now());
      if (recovering) connection.sendStateless('docx-replica-probe');
    },
    async onStateless({
      documentName,
      connection,
      payload,
    }: {
      documentName: string;
      connection: { socketId: string };
      payload: string;
    }) {
      if (payload === 'docx-replica-synced')
        db.prepare('UPDATE replicas SET ready=1 WHERE room=? AND owner=? AND socket=?').run(
          documentName,
          serverId,
          connection.socketId
        );
    },
    async onDisconnect({
      documentName,
      socketId,
      clientsCount,
    }: CollaborationServerSocket & { clientsCount: number }) {
      db.prepare(
        recovering
          ? 'UPDATE replicas SET ready=0 WHERE room=? AND owner=? AND socket=?'
          : clientsCount === 0
            ? 'UPDATE replicas SET ready=2 WHERE room=? AND owner=? AND socket=?'
            : 'DELETE FROM replicas WHERE room=? AND owner=? AND socket=?'
      ).run(documentName, serverId, socketId);
    },
  };
  return {
    storage,
    known,
    presence,
    pendingFormats: () =>
      db
        .prepare('SELECT DISTINCT format FROM replicas WHERE format<>?')
        .all(format)
        .map((row) => String(row.format)),
    pendingRooms: () =>
      Number(
        db.prepare('SELECT COUNT(DISTINCT room) AS n FROM replicas WHERE format<>?').get(format)?.n
      ),
    // Refuse a premature reload before the SDK compares client and server formats.
    recoveryGuard: {
      priority: Number.MAX_SAFE_INTEGER,
      async onAuthenticate({ documentName }: { documentName: string }) {
        if (
          db
            .prepare('SELECT 1 FROM replicas WHERE room=? AND format<>? LIMIT 1')
            .get(documentName, format)
        )
          throw Object.assign(new Error('room-upgrade-pending'), {
            reason: 'room-upgrade-pending',
          });
      },
    },
    // Snapshot the synchronized connections before shutdown resets their ready flags.
    // A missing peer blocks only its own room.
    prepareRecovery(asked: number) {
      if (!recovering) throw new Error('Not a recovery server');
      const ready = db
        .prepare('SELECT room,socket FROM replicas WHERE format=? AND owner=? AND ready=1')
        .all(format, serverId);
      if (ready.length !== asked) throw new Error('Recovery connections changed during drain');
      const sockets = new Set(ready.map((row) => String(row.socket)));
      return () =>
        transaction(() => {
          const rows = db
            .prepare('SELECT room,owner,socket FROM replicas WHERE format=?')
            .all(format);
          const blocked = new Set(
            rows
              .filter((row) => row.owner !== serverId || !sockets.has(String(row.socket)))
              .map((row) => String(row.room))
          );
          const completed = new Set(
            ready.map((row) => String(row.room)).filter((room) => !blocked.has(room))
          );
          for (const room of completed) {
            if (!verified.has(room)) continue;
            db.prepare('DELETE FROM replicas WHERE room=? AND owner=? AND format=?').run(
              room,
              serverId,
              format
            );
          }
        });
    },
    allReconnected: () =>
      !!db.prepare('SELECT 1 FROM replicas WHERE format=?').get(format) &&
      !db
        .prepare('SELECT 1 FROM replicas WHERE format=? AND (owner<>? OR ready=0) LIMIT 1')
        .get(format, serverId),
    close: () => db.close(),
  };
}
