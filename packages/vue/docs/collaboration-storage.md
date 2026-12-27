<!-- Generated from docs/site/content/recipes by scripts/sync-agent-docs.mjs. Edit the source and run `bun run docs:agent`. -->

# Store collaboration rooms

For automatic room migration, we recommend the [Hocuspocus bridge](#plan-a-format-change) with persistent storage. Store each room's state, DOCX export, and digest together. After a format change, the server verifies the export and migrates eligible rooms on first open.

You run the room server and choose the storage. The SDK calls your `CollaborationRoomStorage` through `collaborationServerExtension`. It includes no PostgreSQL or S3 driver. Keep database access on the server. Production use requires an EigenPal Pro License.

## Run the examples

Use the [Hocuspocus storage examples](https://github.com/eigenpal/docx-editor/tree/main/examples/collaboration-hocuspocus#choose-room-storage) to test a server locally. Set one storage option on the server. Keep the client configuration unchanged.

| Example | Server setting | Deployment limit |
| --- | --- | --- |
| Files | None | One writer per room |
| SQLite | `COLLAB_SQLITE_PATH` | One host with local storage and participant recovery |
| PostgreSQL | `COLLAB_POSTGRES_URL` | One writer per room |
| S3 with Moto | `COLLAB_S3_BUCKET` and `COLLAB_S3_ENDPOINT` | One writer per room, local emulator |

These settings belong to the example server. The SDK does not read them or move rooms between stores. Use your own storage and authorization in production. Keep database credentials out of browser configuration.

## Check each installed build

Run this command in each client, server, and background worker installation. Compare the full `COLLABORATION_FORMAT_VERSION` values. Package versions alone cannot show whether two builds can share a room.

```sh
node --input-type=module -e '
  import * as sdk from "@docx-editor.dev/pro/collaboration";
  if (!sdk.COLLABORATION_FORMAT_VERSION) throw new Error("Unknown collaboration format");
  console.log({
    format: sdk.COLLABORATION_FORMAT_VERSION,
    server: typeof sdk.collaborationServerExtension === "function",
    bridge: typeof sdk.collaborationUpgradeActionOf === "function"
  });
'
```

- If `server` is false on the server, update it before you use this example.
- If formats match, rooms on that format need no conversion. Check older saved rooms separately.
- If formats differ, confirm which build wrote the room. Check the target against [Collaboration versions and upgrades](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions). Stop if the direction is unknown. Never overwrite a newer room with an older server.

### Check a saved room without writing

In the target build, call `sdk.collaborationMigrationNeed(state)` with the stored Yjs bytes. Use the same `sdk` import as above. Do not pass the DOCX or compare parts of the format string.

- `current` means the room uses this build's format. You still need to validate its contents.
- `earlier-format` means the room needs migration. This result can also indicate missing or malformed version metadata. Verify the original build and export before you proceed.
- `later-format` means the room requires a newer build. Stop and keep the original state.

If the function is unavailable or throws, stop. Preserve the stored bytes and investigate before you retry.

## Connect PostgreSQL to one room writer

Use this example only when one server owns each room. Stop the old writers and finish their saves before you start replacement writers. This example cannot enforce ownership during overlapping deployments.

Use Node.js 24, Hocuspocus 4, and PostgreSQL 17. Install the server dependencies in your application.

```sh
npm install @docx-editor.dev/core @docx-editor.dev/pro @hocuspocus/server@4 yjs@13 pg@8
npm install --save-dev @types/pg
```

Use an authenticated, tenant-scoped room name. Verify access in `onAuthenticate` before you load the room. Keep one stable name for each document across deployments.

Run `schema` once through your database migration tool. Create a `pg.Pool` and set `extensions: [roomExtension(pool, readDocx)]` in your [Hocuspocus server](https://www.docx-editor.dev/docs/2.x/pro/collaboration-server). Supply your own function to read the original DOCX by room name. Clients can then join with `bootstrap: { kind: 'join' }`.

```ts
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
```

The SDK calls `createRoom` only when `load` returns `null`. Omit `readDocx` only if you let the first participant initialize an empty room. A missing row cannot distinguish a first visit from deleted state. Track room creation separately in your application. If a known room loses its row, throw instead of returning the original DOCX. Let storage errors reach the server.

Save the state and export together. An `export` of `null` on save means you must keep the previous DOCX and digest. The server uses this option while Yjs waits for earlier updates. A DOCX can contain only the edits that Yjs applied. Meanwhile, the stored DOCX lags behind every later edit. Never replace it with a DOCX of the waiting state. See [Rooms that wait for updates](https://www.docx-editor.dev/docs/2.x/pro/collaboration-server#rooms-that-wait-for-updates). The digest covers the exported Yjs state bytes. Keep independent backups because the example retains only one previous state.

The bridge sends `replaces: null` for creation or the previous state's SHA-256 for replacement. Check the actual state bytes because the stored export digest can lag behind edits. Return `false` on conflict. Earlier SDKs omit the condition. Neither path verifies a live owner. Stop and flush earlier writers before switching servers.

## Evaluate S3 and overlapping servers

The [S3 example](https://github.com/eigenpal/docx-editor/tree/main/examples/collaboration-hocuspocus/server/storage/s3) checks conditional updates and object digests. The automated tests use Moto. Test AWS permissions, failure handling, and retention separately in an isolated bucket.

For S3, keep immutable state and DOCX objects under separate keys. Publish one small record that references both objects and their digest. Use conditional creation and replacement with the ETag from the same read. Give every write a unique revision. An ETag cannot replace the state digest or enforce an expiring room lease.

For overlapping servers, use storage that checks live ownership and the expected state in one atomic write. Reject stale writes. Use a unique token per acquisition to distinguish successive holds by the same server. If you cannot enforce these checks, stop and flush all previous writers first.

## Plan a format change

1. Deploy a bridge with the original format to servers, workers, and clients. For `docx-collaboration:1.5.5.1`, use `2.45.1`. The bridge first shipped in `2.45.0`. Both the bridge and target must report `bridge: true` for a live upgrade. Without a bridge, use a coordinated shutdown.
2. Stop new connections to the old server. Request a drain and compare `answered` with `asked` in `rooms-drained`. These counts cover only room connections that support the protocol. Even `0/0` can hide older tabs and disconnected participants. On servers running `2.46.0` or later, `unsupported` reports room connections without the protocol when the count exceeds zero. Count each room connection separately, even for the same user. The `2.45.x` bridge lacks that field. Automatic shutdown continues after a timeout.
3. Check every expected participant and the final save. If someone is missing, keep that room on the previous build. Reconnect the original tab to the same generation and recover its edits before you retry.
4. Verify an independent backup and the export before the target takes ownership. During migration, the target calls your optional `backUp` before it saves the converted room. For format `1.6.6.2`, a failed backup stops migration and emits `room-upgrade-refused` with code `backup-failed`. Check `room-upgraded.backup` for `completed` or `not-configured`. Monitor storage exceptions too. Earlier releases can stop without this event.
5. After conversion, keep the target available. Restoring the previous backup discards later edits. Preserve both generations before you consider a rollback.

### Tell participants what to do

When the SDK provides `collaborationUpgradeActionOf`, pass the failure code to it. Keep the editor open while you resolve the error.

| Failure code | Action | Message for the participant |
| --- | --- | --- |
| `collaboration-client-outdated` | `reload` | Save a local copy of pending edits. Then reload the app. |
| `collaboration-server-outdated` | `wait` | Keep this tab open while the server updates. |
| `room-upgrade-pending` | `wait` | Keep this tab open while the room reconnects. Retry if the first connection times out. |
| `collaboration-format-mismatch` | `null` | The app and server use different formats. Save a local copy and contact support. |

If a room load fails, the server releases the lock and discards queued saves from that load. A retry can return `room-upgrade-pending` until the previous storage operation finishes. If retries continue, check your storage adapter for a stalled release or renewal. Configure storage timeouts that cancel the write before the adapter reports a failure.

A `null` result gives no instruction to refresh. Inspect the original error. For `saved-room-unavailable`, check the server logs and the stored export. See the [room server guide](https://www.docx-editor.dev/docs/2.x/pro/collaboration-server) for recovery steps.

## Test recovery before deployment

1. Save a room, restart the server, reopen it, and compare the document and embedded files.
2. Test a missing export, a stale export, and a failed backup. A matching server can rebuild an export from valid room state. A format change must stop on any of these failures and preserve the original state. Rebuild invalid exports with the original format before retrying.
3. Disconnect a participant with pending edits during an upgrade. Check that the affected room waits while other rooms can upgrade. Never replay updates into another room generation.
4. Store a room that waits for a missing update. Check that your job [detects it](https://www.docx-editor.dev/docs/2.x/pro/collaboration-server#detect-a-waiting-room), and that storage keeps the last complete DOCX. Reconnect the participant that holds the update, and check that the export becomes current.
5. Log the refusal code and both formats. Exclude document text, tokens, and connection URLs.
