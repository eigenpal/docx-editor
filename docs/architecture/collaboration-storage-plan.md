# Plan for collaboration storage adapters

**Status: proposal and storage experiments only.** No new SDK imports are available. Keep this work independent of the bridge and format releases.

## Goal and scope

A team supplies a database connection or bucket, authenticates participants, and routes a room to one owner. The SDK handles storage conflicts, export validation, backups, and recovery coordination. Existing client integrations and custom storage must continue to work.

The first implementation target is PostgreSQL. Evaluate S3 separately. Follow with MySQL and Redis under the same contract. Do not promise automatic recovery solely because a database supports conditional writes.

## Run the experiments

Use Node.js 24, Bun, and a local Docker Engine with Compose v2. Run these commands from the repository root.

```sh
bun test ./scripts/collaboration/storage/recovery.test.ts
node scripts/collaboration/storage/probe.mjs
```

The [Docker probe](../../scripts/collaboration/storage/probe.mjs) creates a unique Compose project and uses only synthetic records. It publishes no ports and uses no application credentials. The [Compose file](../../scripts/collaboration/storage/compose.yaml) isolates the containers on an internal network. Never reuse this test configuration for a deployment. The runner removes its containers and volumes in a `finally` block. After an abrupt termination, identify the specific project with `docker compose ls` before cleaning up its volumes.

| Backend | Primitive under test | Remaining evidence |
| --- | --- | --- |
| PostgreSQL 17 | Conditional insert and update with `RETURNING` | Driver transactions, lease expiry, real state sizes, and failover |
| MySQL 8.4 | Conditional insert and update with affected row counts | Driver flags, binary comparisons, deadlocks, and failover |
| Redis 7 | Single-key Lua comparison and replacement with append-only persistence | Eviction policy, memory limits, persistence loss, and replica promotion |
| S3 API through Moto 5.1.17 | Conditional creation and replacement using ETags | An isolated AWS bucket, ambiguous requests, retention, cost, and latency |

Each probe starts two writers from the same observation. Exactly one create and one competing update must win. Each write includes a fresh revision. Returning to the original owner and content must not make an old write valid again. A delayed cleanup must not erase a newer recovery record. Two tenant keys must stay independent. The database probes repeat reads and reject stale writes after a controlled restart.

These are storage primitive tests. They do not prove that a driver, SDK adapter, or deployment implements the contract. Concurrent calls may reach a service sequentially. Moto uses in-memory storage, so this test skips its restart. The [recovery model](../../scripts/collaboration/storage/recovery.test.ts) specifies expected decisions with synthetic receipts. It does not open a socket, render an editor, or execute a migration.

## 1. Establish one storage contract

**Deliverable.** After the bridge lands, extract the reusable assertions from its SQLite example into a backend-neutral test suite. Keep the existing `CollaborationRoomStorage` interface available. Verify the bridge's `hold`, conditional `save`, and `list` methods before adding capabilities. Keep database dependencies in optional server entry points.

Use one authoritative record per tenant and room. Distinguish the following identifiers.

| Field | Role |
| --- | --- |
| Room generation and format | Identify the document generation and compatible software |
| State digest and export digest | Bind the DOCX export to the exact saved state |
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

**Decision before implementation.** The bridge checks a server ID and state digest. A delayed save can span two acquisitions by the same server. Determine where the SDK captures the original acquisition token. Pass it through queued saves, renewals, releases, and backups. Never substitute the newest token when a delayed request runs. Extend the public contract compatibly if the adapter cannot distinguish these requests.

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

After a crash, let the host run the previous compatible build. Do not launch code selected by room data. Wait for the expected replicas. Drain connected writers, flush the store, and verify the final export. Associate the recovery proof with the final revision. Never clear pending records based only on equal participant counts.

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

Keep these probes opt-in. Do not run Docker in the default unit suite. Record backend versions, failure modes, and skipped checks for each implementation. Require real-service verification before declaring support. No adapter should require a format bump solely to change storage. Review any change to the shared document or wire protocol under the [collaboration compatibility policy](collaboration-compatibility.md).
