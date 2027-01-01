# Server-backed DOCX collaboration

This example connects a React editor to a [Hocuspocus collaboration server](https://tiptap.dev/docs/hocuspocus). Use files, SQLite, PostgreSQL, or S3 for room storage.

The example has two parts:

- `server/server.ts` authenticates connections and stores rooms.
- `src/` joins a room with `useHocuspocusCollaboration`.

## Run the example

Use Node.js 22.18 or later for the server. Hocuspocus v4 targets Node, and Node runs the TypeScript server with type stripping.

Install and build from the repository root:

```bash
bun install
bun run build:packages
```

Start the server in the first terminal:

```bash
bun run dev:collaboration-hocuspocus:server
```

Start the app in the second terminal:

```bash
bun run dev:collaboration-hocuspocus
```

The server uses `ws://127.0.0.1:1234`. Open the app at `http://localhost:5176`.

1. Choose a seat in the first browser.
2. Select the room ID to copy the invite link.
3. Open the link in a private window or another browser profile.
4. Choose a different seat, and edit in both windows.

A Vue app can join the same rooms. See [the Vue example](../vue/README.md#edit-with-other-people).

## Configure the connection

The default shared token is `demo-token`. Set matching server and client values when you change it.

- `PORT` sets the Hocuspocus server port.
- `COLLAB_TOKEN` sets the server token.
- `VITE_COLLAB_URL` sets the WebSocket URL for the app.
- `VITE_COLLAB_TOKEN` sets the token that the app sends.

The app wraps the token in this demo's JSON authentication envelope:

```ts
{ token, collaborationVersion: COLLABORATION_FORMAT_VERSION, createRoom?: true }
```

Only the tab that starts a room sends `createRoom`. A production server derives that permission from the signed token instead.

`shared/admission.ts` creates and validates that envelope. In `onAuthenticate`, the server checks the secret and calls `assertCollaborationFormatCompatibility(collaborationVersion)` before Hocuspocus allows synchronization. Import the version from the installed package; transmit it unchanged. Missing, malformed, and incompatible versions are refused. The example also accepts compatible clients that send its previous `versions` envelope. Those clients can join existing rooms, but they cannot start one, because that envelope has no `createRoom` field. Pass the encoded string as `token`, or return it from a callback to refresh credentials on reconnection.

These self-reported versions prevent accidental connections between incompatible builds. They do not prove which code a client runs. A production server should verify a signed token, derive identity and room permissions from it, and enforce its deployment policy separately.

## Handle a version warning

Keep the editor mounted while the server changes. If the tab uses an older format, save unsent work and select **Reload tab**. The tab rejoins the same room with the same demo seat. The invite link contains only the room ID.

If the server uses an older format, the tab waits and retries. Select **Try again** if the initial connection times out. Check the server log for the participant and server formats. Use the refusal code for application logic.

## Choose room storage

Start the server with one option. The client always uses the same connection settings. The server logs its collaboration format and storage choice.

| Server setting | Use | Limit |
| --- | --- | --- |
| None | [Files](server/room-storage.ts) in `server/.data/` | Run one process per room. |
| `COLLAB_SQLITE_PATH` | [SQLite](server/sqlite-rooms.ts) with participant recovery | Use one host and a local disk. |
| `COLLAB_POSTGRES_URL` | [PostgreSQL](server/storage/postgres/room-storage.ts) with conditional row updates | Stop the old writer before starting a replacement. |
| `COLLAB_S3_BUCKET` | [S3](server/storage/s3/index.ts) with conditional manifest updates | Stop the old writer before starting a replacement. |

Changing the setting selects a separate store. It does not copy existing rooms. Keep secrets in server settings. Never use a `VITE_` variable for storage. Use a disposable database or bucket for this demo. The shared demo token does not restrict access by user or tenant. The PostgreSQL and S3 examples bind the room server to `127.0.0.1`.

### Run PostgreSQL locally

After the package build, run these commands from the repository root in a fresh terminal.

```bash
cd examples/collaboration-hocuspocus
export POSTGRES_PASSWORD="$(openssl rand -hex 18)"
docker run --rm -d --name docx-rooms-pg -e POSTGRES_PASSWORD -p 127.0.0.1:5433:5432 postgres:17-alpine
export COLLAB_POSTGRES_URL="postgresql://postgres:${POSTGRES_PASSWORD}@127.0.0.1:5433/postgres"
docker exec docx-rooms-pg pg_isready -h 127.0.0.1 -U postgres
```

Repeat the last command until PostgreSQL reports `accepting connections`. Then run the following commands in the same terminal.

```bash
bun run init:postgres
bun run server
```

The [PostgreSQL recipe](../../docs/site/content/recipes/collaboration-storage.mdx) supplies the table and storage code. Run setup once. Server startup checks the table without changing it. The `previous` column keeps the state before the last format change.

### Run S3 locally with Moto

Use a fresh terminal at the repository root. The local endpoint uses port 5055.

```bash
cd examples/collaboration-hocuspocus
docker run --rm -d --name docx-rooms-moto -p 127.0.0.1:5055:5000 motoserver/moto:5.1.17
export COLLAB_S3_BUCKET=docx-rooms
export COLLAB_S3_ENDPOINT=http://127.0.0.1:5055
curl --fail --retry 20 --retry-connrefused --retry-delay 1 "$COLLAB_S3_ENDPOINT"
bun run init:moto
bun run server
```

The local endpoint accepts only `http://127.0.0.1:PORT` and uses test credentials. `init:moto` refuses to create an AWS bucket. To evaluate AWS separately, omit the endpoint. Set `AWS_REGION` and `COLLAB_S3_BUCKET` for a dedicated existing bucket. Use the AWS SDK credential chain. Grant bucket lookup, listing, and object read and write access for `rooms/`. AWS requests and storage can incur charges.

The server checks each object's SHA-256 digest. It updates `rooms/<room>/manifest.json` with the ETag from the same read. The manifest references immutable state, DOCX, and previous state objects. Each state or DOCX can use up to 64 MiB. Old and interrupted uploads remain in the bucket. Keep every referenced object and backup when you plan cleanup.

### Check the example

Start the client in a second terminal. Join the same room from two tabs. Edit from each tab and wait for synchronization. Stop only the room server. Restart it with the same settings, reopen the link, and verify both edits. When you finish, stop the test container with `docker stop docx-rooms-pg` or `docker stop docx-rooms-moto`. This removes the disposable data.

The PostgreSQL and S3 examples support one writer per room. They cannot track disconnected tabs or enforce server ownership. Check for unsent work and finish all saves before you change formats. In your application, authorize room creation separately. Keep an independent record of room IDs. If a known row or manifest disappears, refuse creation and restore it from backup.

Run the automated checks from the repository root. These commands start isolated containers. They use no application credentials or host ports.

```bash
node scripts/collaboration/storage/probe.mjs postgres
node scripts/collaboration/storage/probe.mjs s3
```

## Test storage and crash recovery

Use this separate check for storage with room ownership and listing, such as SQLite. Run it from this directory.

```bash
node server/check-storage.ts
node server/check-storage.ts /absolute/path/to/test-storage.mjs
```

The first command uses temporary SQLite storage. The second loads your test module. Export `openTestRooms(directory, serverId, format)` and return `{ storage, close }`. Each call must open an independent connection to the same disposable database. Keep the database available across connection closes. Use the supplied directory for temporary files. The check writes synthetic bytes. Never point it at production data.

### Recover a room on one host

Use this optional example for a replacement deployment on one host. It requires Node.js 22.18 or later and a persistent local disk. Do not share SQLite over a network filesystem.

[Protect waiting rooms](https://www.docx-editor.dev/docs/2.x/pro/collaboration-server#protect-waiting-rooms-during-rollout-and-rollback) before either installation starts. SQLite lists rooms at startup. The bridge can replace the last complete export without any client connection. Isolate waiting rooms from both recovery and background jobs. If you cannot isolate them, stop automatic recovery.

1. Set `COLLAB_SQLITE_PATH` to the same absolute database path in both installations. Create the parent directory first. The database starts empty. It does not import rooms from the file example.
2. Deploy the bridge server and client before changing formats. Use this example’s [recovery script](server/recover-rooms.ts) with the `2.45.0` or `2.45.1` bridge. Keep the bridge SDK, room format, and other dependencies in place.
3. Stop the previous server. On the replacement, set `COLLAB_PREVIOUS_SERVER` to the absolute path of the previous `server/server.ts`. Use a trusted, read-only installation. The previous server inherits the port, credentials, and process environment.
4. Start the replacement. Route reconnects to the same address during recovery. Allow more than 120 seconds for startup.

After a crash, the replacement temporarily runs the previous server when it detects outstanding connections. Updating only the replacement does not change the previous server’s recovery script. The script waits up to 90 seconds for the original tabs. It allows 10 seconds for replies and retries once if replies are missing. It refuses an incomplete drain, an unsupported connection, or a change in the connection count between attempts.

The replacement accepts recovered rooms after the previous process stops and verifies the stored exports. A missing tab keeps its room on the previous format. Other verified rooms can open. The server logs the number of pending rooms. Keep affected tabs open and save local copies. Retry the replacement with the previous build available when those tabs can reconnect. A failed drain or incorrect build stops the replacement. Inspect the failure before retrying. If a tab never returns, reconcile the saved copies with the previous room before any manual migration.

This example tracks one provider per tab. Its random connection ID does not prove identity. Authenticate and authorize every reconnect. Replace the demo token before deployment. For multiple hosts, use shared transactional storage and route each room to one owner. Test lease expiry, lost connections, failed writes, and backup restoration in that environment.

## Store and export rooms

The server uses `collaborationServerExtension` from `@docx-editor.dev/pro/collaboration` for the room's part: the client format check, the room document preparation, the room generation check, the saved-room check, and storage. [The server](server/storage/open.ts) selects the storage implementation.

By default, the server stores rooms in `server/.data/`. Each room has a `.ydoc` file with its state, a `.ydoc.docx` export of that state, and a `.ydoc.docx.sha256` file with the SHA-256 of the exported state. The server also keeps a `.room` record for each room it created. Before the extension admits a saved room, it checks the room's format and exports the room to validate its content. A room that fails is refused, and the live room stays unchanged.

The server creates a room only for the tab that starts it. That tab asks for a new room in its authentication envelope; an invite link only joins, and the server refuses a room it does not know. To create the room, the server seeds it from `examples/vite/public/sample.docx` with `createCollaborationState`. The extension stores the room state and its export before anyone syncs, and the file store writes a `.room` record. The file store also adds missing records when it loads existing state. Run one server process for each room. Participants join the seeded room, so no participant uploads the document or receives it back. For more information, see [Seed new rooms on a server](https://www.docx-editor.dev/docs/2.x/pro/collaboration#seed-new-rooms-on-a-server).

If a room has a record but no state, the server refuses it with `saved-room-unavailable` and does not seed it again. A second seed would replace every edit with the original document. Participants keep their copies while you restore the `.ydoc` file. A document that cannot seed a room, such as one over the seed size limit, is refused with its failure code, such as `baseline-too-large`.

Keep the export and its digest together. The digest tells a later server whether the export belongs to the stored state. It does not prove that the export holds every edit. See [Rooms that wait for updates](https://www.docx-editor.dev/docs/2.x/pro/collaboration-server#rooms-that-wait-for-updates).

When a fresh build of a saved room's content is at most half the size and at least 1 MiB smaller, the extension compacts the room with `compactCollaborationState` and stores the new generation in place of the old state, because the server sets `compactOnLoad`. The server replaces each file atomically, so an interrupted write leaves either its previous state or its complete replacement. If compaction throws `CollaborationSchemaError`, the server keeps the stored state unchanged. `beforeHandleMessage` calls `checkCollaborationRoomGeneration`, which refuses a client that still holds the room from before a compaction. That client reports `room-generation-changed` and can rejoin. For more information, see [Compact rooms on a server](https://www.docx-editor.dev/docs/2.x/pro/collaboration#compact-rooms-on-a-server).

### Recover after a version mismatch

Preserve local and offline edits before reloading browser tabs. Upgrade the app, room server, and export workers together. The server rejects incompatible clients before synchronization.

For saved rooms and offline work, follow the [collaboration upgrade guide](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions). Pause editing and preserve pending work before exporting with the compatible previous build. Verify the DOCX, then create a replacement room. Collaboration undo history starts afresh.

### Upgrade saved rooms on load

When a server of a later collaboration format loads a room, the extension creates the room again from the stored export, checks the new room against the export, and stores it. The file store keeps the earlier state as `<room>.ydoc.previous`. The server log names each upgraded room, and each room that it did not upgrade with the reason.

Stop the server of the earlier build before you start the server of the later build. An earlier server that still holds a room stores it later, over the upgraded room.

The server does not upgrade a room that has no export, a room whose export is of another state, or a room whose state is larger than 64 MiB. It refuses that room with `saved-room-unavailable`. For files, use the migration scripts below. For other stores, verify the original state and export before retrying.

### Try an upgrade with disposable files

These scripts always use `server/.data/`, regardless of the storage settings. Use a disposable checkout. `server/simulate-format-change.ts` lets you watch an upgrade with one release. It rewrites each saved room so that the room names an earlier format. The document in the room does not change. Use it only on rooms that you do not need.

1. Start the server and the app, open a room, and type some text.
1. Close the tab, and stop the server with Ctrl+C. The server stores the room with a current export before it stops.
1. Run `node server/simulate-format-change.ts`. It prints `now names an earlier format` for each room.
1. Start the server again, and open the same room link.

The server log shows `upgraded from ... to ...` for the room, and the editor shows your text. `server/.data/` now holds `<room>.ydoc.previous`, the state before the upgrade.

To see a refusal, delete `<room>.ydoc.docx` after step 3. The server then logs `not upgraded: no-export`, and the tab reports that the room is unavailable.

### Migrate saved rooms

Two scripts move every saved room to the current collaboration format with the public migration API, `collaborationMigrationNeed` and `migrateCollaborationRoom`. `server/room-migration.ts` holds what depends on storage: where rooms and exports are, the backup, the atomic write, and one result for each room. Replace it with your own storage. For the procedure on any storage, see [Migrate rooms on a server](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#migrate-rooms-on-a-server).

To migrate the rooms, follow these steps:

1. Ask users to synchronize pending edits or save a local DOCX for reconciliation. Stop the server and every background writer.
1. Back up the complete data directory and retain the build that can open it.
1. Copy `server/export-rooms.ts` and `server/room-files.ts` into a directory where the build that created the rooms is installed. The scripts need Node.js 22.18 or later. Replace `2.27.0` with that release:

   ```bash
   mkdir room-export && cd room-export
   npm init -y && npm pkg set type=module
   npm install @docx-editor.dev/pro@2.27.0 @docx-editor.dev/core@2.27.0 yjs@^13.6.32
   ```

1. Run `node export-rooms.ts --check --data-dir "/absolute/path/to/server/.data"` with the earlier build. Use the script from this checkout. It opens each saved room without writing any files. It exits with status 1 if an update waits or a room cannot open.
1. If updates are missing, keep the original room and its last complete export. [Protect waiting rooms](https://www.docx-editor.dev/docs/2.x/pro/collaboration-server#protect-waiting-rooms-during-rollout-and-rollback) before starting a recovery server. Use an isolated copy with a protected server for that format. Follow [the recovery procedure](https://www.docx-editor.dev/docs/2.x/pro/collaboration-server#get-the-missing-update) before repeating the check on the restored room.
1. In that directory, run `node export-rooms.ts --data-dir "/absolute/path/to/server/.data"`. Replace the quoted path with your stopped server's data directory. It writes `<room>.migration.docx` beside each room, with `<room>.migration.sha256`, the SHA-256 of the state it exported. If a room fails with `not-initialized`, it holds no document: move both `<room>.ydoc` and its `<room>.room` record out of the data directory together, keep them with your backups, and run the export again. The room ID is then retired: an invite to it reports that the room does not exist. Moving only the `.ydoc` file makes the server refuse the room as a saved room it cannot open.
1. Return to `examples/collaboration-hocuspocus` in the checkout with the target build. Install dependencies and build packages with the repository-root commands in [Run the example](#run-the-example). Run `node server/migrate-rooms.ts --dry-run --report report.json` from the example directory. For each room, it seeds a new room from the export and checks the new room against the export: every XML part, every media file, and every link target. It prints one line for each room and a summary, writes the results to `report.json`, and leaves room files unchanged. The report file is still written.
1. If any room is not `would-migrate` or `current`, stop and resolve it as the following table describes. Otherwise, run `node server/migrate-rooms.ts`. It keeps each earlier state as `<room>.ydoc.previous` and writes the new state in its place. Rooms already in the current format stay as they are, so a second run after an interruption migrates only the rest.
1. Check that the write run exits with status 0. Start the server with the new build. Open migrated rooms with two clients, edit, and verify DOCX export.

Both scripts accept `--data-dir <dir>` and `--help`. They refuse unknown options with exit status 2.

Each room ends in one of these outcomes:

| Outcome | Meaning |
| --- | --- |
| `current` | The room uses the current format, and its document passes validation. |
| `migrated`, `would-migrate` | The new room passed the check. A dry run reports `would-migrate`. |
| `failed-check` | The new room differs from the export. The room is not changed. |
| `no-export` | The room has no export. Run `export-rooms.ts` with the earlier build. |
| `stale-export` | The room changed after its export. Export it again, so no edit is lost. |
| `later-format` | A later build wrote the room. This build does not open or replace it. |
| `error` | For `remote-apply-failed`, recover missing updates with the previous deployment and repeat the export. For other errors, check the room and export. For `not-initialized`, the state holds no document that a build can open: move `<room>.ydoc` and `<room>.room` out of the data directory together, and keep them with your backups. The room ID stays retired. |

A write run can migrate some rooms before another room fails. Keep all servers stopped if it exits with status 1. Resolve the failure and run it again. To cancel instead, restore all migrated rooms before starting the earlier build. Never serve mixed formats with one deployment.

`migrate-rooms.ts` exits with status 1 unless every room is `current`, `migrated`, or `would-migrate`. Its output names each differing paragraph by its part and position, without document text. `report.json` holds the text of differing paragraphs, so keep it with the room data. A line that counts paragraphs as not editable names text that the new room keeps but the editor cannot show; check those rooms before you resume editing.

Keep the backups until you accept the migration. The `.previous` file holds one earlier generation; keep separate backups across later migrations.

To roll back, stop all writers and preserve pending client work. Export post-migration edits with the target build before restoring anything. Copy each migrated room's `<room>.ydoc.previous` over `<room>.ydoc`. [Isolate waiting rooms](https://www.docx-editor.dev/docs/2.x/pro/collaboration-server#protect-waiting-rooms-during-rollout-and-rollback) before starting the earlier build. Startup jobs can replace exports without client connections. Check each build and its custom jobs. Use a fresh browser persistence key and reconcile the saved DOCX files separately. Migrated updates cannot replay into the restored generation. Collaboration undo history starts afresh in a migrated room.

### Check admission and recovery

Run the example tests from the repository root:

```bash
bun run --filter docx-editor-example-collaboration-hocuspocus test
```

The tests exercise admission, room storage, and room migration without starting a server. They cover matching, missing, older, future, and malformed version claims; incorrect secrets; an export that stays with the digest of its state; room names that reach no file outside the data directory; and a migration that keeps every paragraph of the export.

Hocuspocus stores room snapshots. `readCollaborationDocument` exports a room to DOCX.

## Customize people and carets

`src/people.ts` defines each person's ID, name, color, and local avatar URL. The app uses this record for carets, the room bar, and comment cards under the EigenPal Pro License.

Presence sends an actor ID, display name, and color. Each replica resolves the avatar locally through `DocxEditor.AuthorStyle`. The demo serves its avatar files from `public/avatars/`.

An `actorId` identifies one editor attachment, not one person. The same person in two tabs has two actor IDs. The DOCX stores comment authors as `w:author`, not as actor IDs.

`DocxEditorCollaboration.CaretLabels` renders custom labels inside the React tree. Removing it restores the standard name labels. Caret labels use `aria-hidden` and do not accept pointer events.

Close carets can produce overlapping labels. The editor does not apply collision avoidance.
