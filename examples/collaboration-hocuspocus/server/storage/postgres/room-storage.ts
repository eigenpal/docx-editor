// room-storage.ts
import {
  collaborationServerExtension,
  createCollaborationState,
  type CollaborationRoomStorage,
  type StoredCollaborationRoom,
} from '@docx-editor.dev/pro/collaboration';

export const schema = `create table collaboration_rooms (
  name text primary key,
  state bytea not null,
  docx bytea,
  digest text,
  previous bytea,
  check ((docx is null) = (digest is null))
)`;

interface Row {
  state: Uint8Array;
  docx: Uint8Array | null;
  digest: string | null;
}

interface Database {
  query(sql: string, values: unknown[]): Promise<{ rows: Row[]; rowCount: number | null }>;
}

// Earlier SDKs call save with two arguments. The bridge adds a condition.
type Condition = { replaces: string | null; serverId?: string };

export function roomStorage(db: Database): CollaborationRoomStorage {
  async function save(name: string, room: StoredCollaborationRoom): Promise<void>;
  async function save(
    name: string,
    room: StoredCollaborationRoom,
    condition: Condition
  ): Promise<boolean>;
  async function save(
    name: string,
    room: StoredCollaborationRoom,
    condition?: Condition
  ): Promise<void | boolean> {
    const values = [name, room.state, room.export?.docx ?? null, room.export?.stateDigest ?? null];
    const insert =
      'insert into collaboration_rooms (name, state, docx, digest) values ($1, $2, $3, $4)';
    if (condition) {
      if (condition.serverId !== undefined) return false; // This example has no room holds.
      const result =
        condition.replaces === null
          ? await db.query(insert + ' on conflict (name) do nothing', values)
          : await db.query(
              `update collaboration_rooms set
               state = $2, docx = coalesce($3, docx), digest = coalesce($4, digest)
             where name = $1 and encode(sha256(state), 'hex') = $5`,
              [...values, condition.replaces]
            );
      return result.rowCount === 1;
    }

    // Only the single writer can use the earlier, unconditional API.
    await db.query(
      insert +
        ` on conflict (name) do update set
        state = excluded.state,
        docx = coalesce(excluded.docx, collaboration_rooms.docx),
        digest = coalesce(excluded.digest, collaboration_rooms.digest)`,
      values
    );
  }

  return {
    async load(name) {
      const { rows } = await db.query(
        'select state, docx, digest from collaboration_rooms where name = $1',
        [name]
      );
      const row = rows[0];
      if (!row) return null;
      const exported = row.docx && row.digest ? { docx: row.docx, stateDigest: row.digest } : null;
      return { state: row.state, export: exported };
    },

    save,

    async backUp(name, state) {
      const { rowCount } = await db.query(
        'update collaboration_rooms set previous = $2 where name = $1 and state = $2',
        [name, state]
      );
      if (rowCount !== 1) throw new Error('Room changed before backup');
    },
  };
}

export function roomExtension(
  db: Database,
  readDocx?: (name: string) => Promise<Uint8Array | null>
) {
  return collaborationServerExtension({
    storage: roomStorage(db),
    async createRoom({ roomName }) {
      if (!readDocx) return null;
      const docx = await readDocx(roomName);
      if (!docx) throw Object.assign(new Error('unknown-room'), { reason: 'unknown-room' });
      return createCollaborationState(docx, { documentId: roomName });
    },
  });
}
