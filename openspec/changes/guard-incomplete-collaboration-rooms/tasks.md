## 1. Preserve waiting updates

- [x] 1.1 Exercise real peer edits with delayed delivery, including a deletion without an insertion.
- [x] 1.2 Preserve readable waiting state and the previous export on store and unload.
- [x] 1.3 Reject unreadable updates. Keep the live room available for recovery.
- [x] 1.4 Defer compaction. Refuse migration with a matching partial export.
- [x] 1.5 Check the recovered state and export the complete document.
- [x] 1.6 Defer export backfill while a room waits for an update.
- [x] 1.7 Check offline exports with `bun test ./examples/collaboration-hocuspocus/server/room-migration.test.ts`. Preserve the previous files while an insertion or deletion waits.

## 2. Verify the boundary

- [x] 2.1 Check Hocuspocus unload after a deletion that triggers no store.
- [x] 2.2 Measure record reads during unrelated typing and release observers after use.
- [x] 2.3 Check positive controls for complete rooms, conditional writes, and failed stores.
- [x] 2.4 Document detection, recovery, and a separately approved fork as a last resort.
- [x] 2.5 Record the compatibility decision without changing the format.
- [x] 2.6 Check that a cached relationship cannot hide an unreadable change outside the document story.
- [x] 2.7 Follow a split from the main document to a relationship. Reopen the last readable state after a failed save.

Run `bun test ./packages/pro/src/collaboration/__tests__/room-pending-updates.test.ts`. Before release, also run the [published compatibility checks](../../../docs/architecture/collaboration-compatibility.md) and [saved-room check](../../../docs/architecture/collaboration-storage-plan.md#test-a-saved-room-across-two-builds).

## 3. Reconnect during an unload

- [x] 3.1 Reproduce an overlapping store and a second update that triggers no store. Check both cases with real connections.
- [x] 3.2 Order saves for each live document through completion. Keep other rooms independent.
- [x] 3.3 Preserve updates received during an unload even when no further store runs. Check pending insertions and deletions separately.
- [x] 3.4 Exercise a failed save, a subsequent save, and a real ownership conflict. Check the persisted state and the last complete export.
- [x] 3.5 Check resource use during repeated reconnects. Record the compatibility decision and the operator checks.
- [x] 3.6 Delay a separate host hook on a clean room. Reconnect with a deletion alone, disconnect, and verify recovery after unload.
- [x] 3.7 Release cached readers on a failed interval save. Export the complete room when the missing update arrives.
- [x] 3.8 Register a delayed hook in the host's `onConfigure` callback. Test a changed hook order and a successful retry.

Run `bun test ./packages/pro/src/collaboration/__tests__/room-save-order.test.ts`. Check the number of writes during a burst, listener cleanup, and the [deployed storage adapter](../../../docs/site/content/pro/collaboration-server.mdx#protect-waiting-rooms-during-rollout-and-rollback).

## 4. Keep unsaved edits after an export error

- [x] 4.1 Reproduce an export error with both pending queues empty. Check the last good snapshot and another participant's edit.
- [x] 4.2 Refuse unload until a repair passes the full check. Reopen the state and DOCX using fresh readers.
- [x] 4.3 Recheck the next connected store after a failed final export, even within the export interval.
- [x] 4.4 Distinguish an empty room from a seeded document, even before the first write. Retain the document through repair.
- [ ] 4.5 Bound work for large rooms and repeated reader eviction. Full reads still run on the server thread.
- [x] 4.6 Check the first state-only save. Preserve the previous state on invalid text, duplicate relationships, and invalid projected attributes.
- [x] 4.7 Bound reader count and encoded input. Verify eviction, replacement, recovery, and cleanup.

Run `bun test ./packages/pro/src/collaboration/__tests__/{collaboration-server,room-validation,room-save-order,room-pending-updates}.test.ts`. Check the stored state and the DOCX separately. Repeat after a second participant reconnects.
