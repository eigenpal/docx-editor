# Plan for collaboration storage adapters

The [official example](../../examples/collaboration-hocuspocus/README.md#choose-room-storage) supports files, SQLite, PostgreSQL, and S3. Use the [storage recipe](../site/content/recipes/collaboration-storage.mdx) for application code. The SDK has no built-in database drivers. The shared ownership and recovery work below remains a proposal.

## Goal and scope

In the proposed design, you supply storage, authenticate participants, and route each room to one owner. The SDK handles storage conflicts, export validation, backups, and recovery coordination. Existing clients and custom storage must continue to work.

The first implementation target is PostgreSQL. Evaluate S3 separately. Follow with MySQL and Redis under the same contract. Do not promise automatic recovery solely because a database supports conditional writes.

## Run the experiments

CI selects storage checks from the pull request diff. On a push to `main`, CI compares against the previous commit from the push event. The existing `typecheck` job runs the [selector](../../scripts/collaboration/storage/select.mjs) once. A failed probe fails that job.

| What changes | Docker services |
| --- | --- |
| Documentation, unit model, or unrelated code | None |
| A backend's probe, Compose file, or driver | Only that backend |
| Shared example storage code, example driver checks, or example dependencies | PostgreSQL and S3 |
| Shared SQL helper | PostgreSQL and MySQL |
| Common probe, selector, room storage contract, generation, migration, or recovery logic | All four |

Keep backend probes under `scripts/collaboration/storage/<backend>/`. Put example drivers under `examples/collaboration-hocuspocus/server/storage/<backend>/`. Use `packages/pro/src/collaboration/storage/<backend>/` for future SDK drivers. The selector combines changes and checks both sides of renames. Shared SDK or probe changes select every backend by default.

Use Node.js 24 and Bun from the repository root. Preview your selection without Docker. The comparison includes committed, staged, unstaged, and untracked files since the merge base.

```sh
node scripts/collaboration/storage/probe.mjs --changed origin/main --list
bun test ./scripts/collaboration/storage/select.test.ts ./scripts/collaboration/storage/recovery.test.ts
```

With Docker Engine and Compose v2, choose one command to run the affected services, named services, or all services.

```sh
node scripts/collaboration/storage/probe.mjs --changed origin/main
node scripts/collaboration/storage/probe.mjs postgres s3
node scripts/collaboration/storage/probe.mjs
```

The [Docker probe](../../scripts/collaboration/storage/probe.mjs) starts up to two selected services at once. Each service has a separate Compose project with external networking disabled. The probe uses synthetic records and runs commands inside the containers. It publishes no ports and needs no application credentials. Never reuse this test configuration for a deployment.

The probe sends `SIGKILL` to each disposable database and restarts the same container. It removes its containers and volumes on success or failure. If you interrupt the runner, match its printed project name with `docker compose ls --all`. Replace `room-probe-uuid` and `postgres` with the verified project and service.

```sh
docker compose -p room-probe-uuid -f scripts/collaboration/storage/postgres/compose.yaml down --volumes
```

| Backend | Primitive under test | Remaining evidence |
| --- | --- | --- |
| PostgreSQL 17 | Conditional writes, expired holds, and reacquisition by the same server | Driver transactions, expiry during lock contention, real state sizes, and failover |
| MySQL 8.4 | Conditional InnoDB writes with binary keys and affected row counts | Driver flags, deadlocks, expiry, and failover |
| Redis 7 | Single-key Lua comparison and replacement with append-only persistence | Eviction policy, memory limits, persistence loss, and replica promotion |
| S3 API through Moto 5.1.17 | Conditional creation and replacement using ETags | An isolated AWS bucket, ambiguous requests, retention, cost, and latency |

Each backend must pass these checks.

- Start two writers from the same observation. Exactly one create and one competing update must win.
- Discard a write response, read back the attempted revision, and reject duplicate delivery.
- Restore the original owner and content with a fresh revision. Reject the old write.
- Replace a socket and reject its delayed disconnect. Check the stored record after each rejection.
- Keep tenant and room names distinct even when they contain the same separator.
- For each database, read the acknowledged record after restart. Reject stale writes and accept a fresh write.

These experiments test storage operations. Concurrent calls can reach a service sequentially. Discarding a response simulates one outcome of a timeout. It does not interrupt a network connection. A process restart does not simulate power loss or replica failover. Moto stores data in memory, so the probe skips its restart.

The [recovery model](../../scripts/collaboration/storage/recovery.test.ts) runs in the unit suite without Docker. It checks decisions with synthetic receipts. For PostgreSQL and S3, the [driver check](../../examples/collaboration-hocuspocus/server/storage/check.mjs) also runs the actual example and SDK code. A disposable Node.js 24 container shares the service's isolated network. Bun bundles the workspace sources, so CI can run the check before building packages.

The driver check races two creations and two replacements. It rejects stale saves and unsupported holds. It preserves a previous export and refuses a migration without a matching export. It then verifies the backup, migration, and reopened DOCX. PostgreSQL also reopens the room after a forced restart. Moto tests missing and damaged objects and corrupt manifests. The driver also verifies a completed write after a simulated lost response. These examples require one writer per room. They cannot coordinate overlapping deployments or recover unacknowledged edits after a crash.

### Test a saved room across two builds

Use the optional [saved-room check](../../scripts/collaboration/storage/room-smoke.mjs) before a format change. It runs locally. CI does not build two additional releases for each storage change.

1. Choose a published fixture from [the catalog](../../.collaboration/releases.json). Its format must match the bridge. Choose a later target with a different format. Both builds must support the upgrade protocol.
2. In each trusted build's source directory, run the following commands. Use the printed absolute installation paths for `BRIDGE` and `TARGET`. Each installation includes its own packages, Yjs runtime, and test worker.

```sh
bun install --frozen-lockfile
bun run build:packages
bun run notices:generate
node --input-type=module -e '
  import { packCandidate } from "./scripts/collaboration/installation.mjs";
  console.log(await packCandidate());
'
```

3. Run the following command from the checkout that contains the storage probes. The example uses a 2.44.0 room. Replace both paths. Omit the service names to check all four backends.

```sh
BRIDGE=/absolute/path/to/first/pack-directory
TARGET=/absolute/path/to/second/pack-directory
node scripts/collaboration/storage/probe.mjs --release 2.44.0 \
  --bridge "$BRIDGE" --target "$TARGET" postgres s3
```

Expect one passing `upgrade and reopen` test per selected service. The check verifies the fixture hashes and reads the formats from the installed packages. It runs the server extension for each build in a separate process.

- Refuse a missing or stale export and a failed backup. Verify that storage keeps the original room.
- Create the export with the bridge. Change the stored revision during backup and reject the stale save. Retry from storage, upgrade once, and verify the backup. Refuse an older writer after the upgrade.
- Edit the room and save it. Restart the disposable database, except for Moto. Reopen both the saved state and the DOCX with another editor. Compare the document, including embedded files.

The check uses a test-only, single-writer transport and small fixtures. Never use that transport for customer documents. It cannot verify production drivers, overlapping owners, or recovery of edits in disconnected tabs. Run the [release compatibility checks](./collaboration-compatibility.md) separately. A passing saved-room check cannot authorize a live format change.

## 1. Establish one storage contract

**Deliverable.** After the bridge lands, extract the reusable assertions from its SQLite example into a backend-neutral test suite. Keep the existing `CollaborationRoomStorage` interface available. Verify `load`, `hold`, conditional `save`, `backUp`, and `list` before adding capabilities. Keep database dependencies in optional server entry points.

Use one authoritative record per tenant and room. Distinguish the following identifiers.

| Field | Role |
| --- | --- |
| Room generation and format | Identify the document generation and compatible software |
| State digest and `export.stateDigest` | Compare the stored state with the state used to produce the DOCX export |
| Owner, expiry, and acquisition token | Identify one period of exclusive ownership, including repeated acquisitions by the same process |
| Revision | Invalidate old writes after every change, including an ownership or recovery change |
| Backup reference | Retain the preceding generation independently of the active record |
| Pending replicas | Track which authenticated participants must reconnect before migration |

Use opaque, tenant-scoped identifiers. Bound name and object sizes. Refuse missing permissions, invalid records, and unavailable storage explicitly. Only a confirmed missing record can create a room.

1. Acquire an empty or expired room atomically, including a room without state. Generate a fresh token for every acquisition.
2. Renew or release only a live hold that matches the acquisition. Use trusted time. Stop accepting edits when ownership becomes uncertain.
3. Save only when the expected revision, prior digest, and live ownership still match. Compare and write in one operation. An export-only backfill must never replace active edits.
4. Preserve the previous export when no export accompanies a save. Refuse migration if its digest differs. Verify the backup before switching generations.
5. On a timeout, reread the committed record and identify the attempted write before retrying. Never retry a stale snapshot against a fresh revision.
6. Paginate room listings. Limit parallel export work. Skip active rooms and report failed, skipped, and completed counts separately.

### Test a delayed save after reacquisition

The [bridge's SQLite example](https://github.com/eigenpal/docx-editor/blob/412701d78b9615165708a5234f930fdf990df5a7/examples/collaboration-hocuspocus/server/sqlite-rooms.ts) checks a server ID and state digest. You can reproduce a limitation by calling the storage methods directly.

1. Acquire a room as server A. Store state X and retain its digest.
2. Prepare a save of Y with A's server ID and X's digest. Delay that call.
3. Release the room. Acquire it again as A without changing X.
4. Submit the delayed save. The example accepts Y because the server ID and digest still match.

This sequence tests the storage interface. Also test the server lifecycle with a pending save. Delay `save` during the last disconnect and reconnect before it returns. Verify that the server keeps the same room and hold. Finish the save, disconnect, and verify that the next connection acquires another hold.

Hocuspocus 4.9.0 kept the hold during this reconnect in the single-host example. A storage client that retries an earlier write can bypass that ordering. The PostgreSQL experiment expires the first hold and issues a fresh acquisition token. It rejects the delayed save and accepts a save from the current holder.

Capture the token when you acquire the room. Pass it through queued saves, renewals, releases, and backups. Never substitute the newest token when a delayed request runs. Extend the public contract compatibly if the adapter cannot distinguish these requests.

**Exit criteria.** Test two independent connections, lease expiry during conversion, delayed release, duplicate delivery, interrupted backup, stale export, and concurrent creation. Verify that every rejected write leaves the stored version unchanged. Test a lost response after a successful commit separately from a failed commit.

## 2. Implement PostgreSQL first

Propose `postgresStorage({ pool, namespace })` as a server-only factory. Provide versioned SQL migrations and a read-only readiness check. Do not provision production resources on import.

- Store state and exports as binary data. Use a composite tenant and room key. Keep generation backups separately.
- Use database time for expiry checks. Keep conversion and network work outside transactions. Compare the expected revision again at commit.
- Verify the limit for large rooms, transaction duration, contention, connection pool exhaustion, and backup retention. Test rollback after process termination and after a client loses the commit response.

**Exit criteria.** Run the common suite with the supported PostgreSQL driver. Rehearse a cutover on a copy. Stop prior writers, compare room counts and digests, then switch routing. Keep the source read-only until acceptance. Preserve later edits before any rollback.

## 3. Evaluate S3

Propose `s3Storage({ client, bucket, prefix })` only after a real AWS test. Keep immutable state and export objects outside one small manifest. Upload and verify objects before publishing their references. Use conditional object creation and replacement for the manifest. Use an ETag for concurrency and a separate SHA-256 digest for document integrity.

Include a fresh revision even if the room returns to earlier content. Never rely on two independent object writes as one transaction. Reconcile ambiguous responses. Test concurrent renewals, delayed writes across expiry, clock skew, listing pagination, and object cleanup. Retain every referenced object and backup across cleanup. Measure requests per active room, transfer costs, and latency for large documents.

**Decision.** A conditional write alone cannot evaluate an expiry timestamp at commit. Prove safe ownership transfer under delayed requests. If that proof fails, coordinate through PostgreSQL and use S3 only for immutable blobs. Document both dependencies explicitly.

## 4. Coordinate crash recovery

Persist replica records before accepting edits. Bind each replica to its authenticated tenant, room, participant, and generation. Treat the replica ID as a correlation value only. A replacement socket invalidates the old socket's disconnect notification.

After a crash, let the host run the previous compatible build. Do not launch code selected by room data. Wait for the expected replicas. Drain connected writers, flush the store, and verify the final export.

Record one server-verified receipt for each expected replica. Bind it to the authenticated participant, socket, tenant, room, generation, acquisition token, revision, and state digest. Two tabs from one participant need separate receipts. Check the live hold and final revision atomically when clearing pending records. If either changes, repeat verification. Never clear pending records based only on participant counts.

If a participant cannot reconnect, block only that room. Keep other rooms available. Offer a local copy before refreshing. A server cannot reconstruct edits that exist only in a lost browser. Provide an explicit, audited reconciliation procedure for permanently missing participants.

**Exit criteria.** Test duplicate receipts, new tabs, expired owners, stale disconnects, changes during drain, and independent rooms. Repeat after process interruption at each durable write. Require a verified state and current export before releasing the recovery block.

## 5. Document setup and diagnostics

Publish a minimal setup for each verified driver and a migration guide for existing storage. Keep custom storage and coordinated shutdown available. Report missing ownership checks, unsupported versions, stale exports, blocked recovery, and ambiguous commits with stable codes. Include the action to take. Exclude credentials, connection URLs, and document text from diagnostics.

Add capability checks and copyable examples to the server guide and package README. Verify agent-facing summaries, release data, and the published documentation index after the site sync. Test examples against installed packages. Check API snapshots, optional dependencies, and browser bundle isolation. Record a compatibility decision and changeset for implementation changes.

**Exit criteria.** A developer can verify prerequisites, identify an unsafe deployment, run the storage checks, and recover a blocked room using the guide.

## 6. Qualify MySQL and Redis independently

- **MySQL.** Use InnoDB, binary keys, database time, and versioned conditional updates. Verify driver affected-row behavior and transaction isolation. Retry deadlocks with a fresh read. Test packet limits and lock contention.
- **Redis.** Keep related keys in one cluster slot. Compare and update atomically. Separate ownership expiry from data retention. Require an explicit durability policy and prevent eviction of room state. Test persistence, memory pressure, and failover that loses an acknowledged write.

**Exit criteria.** Run the same suite for each driver. If failover can revive a stale owner, restrict that configuration. Offer Redis as a cache only when it cannot guarantee durable ownership.

## Release boundaries

Keep Docker out of the default unit suite. Extend the selector tests when adding a backend or moving its files. Record backend versions, failure modes, and skipped checks for each implementation. Require real-service verification before declaring support. No adapter should require a format bump solely to change storage. Review any change to the shared document or wire protocol under the [collaboration compatibility policy](collaboration-compatibility.md).
