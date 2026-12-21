## 1. Preserve waiting updates

- [x] 1.1 Exercise real peer edits with delayed delivery, including a deletion without an insertion.
- [ ] 1.2 Preserve readable waiting state and the previous export on store and unload.
- [ ] 1.3 Reject unreadable updates. Keep the live room available for recovery.
- [x] 1.4 Defer compaction. Refuse migration with a matching partial export.
- [ ] 1.5 Check the recovered state and export the complete document.
- [ ] 1.6 Defer export backfill while a room waits for an update.
- [x] 1.7 Check offline exports with `bun test ./examples/collaboration-hocuspocus/server/room-migration.test.ts`. Preserve the previous files while an insertion or deletion waits.

## 2. Verify the boundary

- [ ] 2.1 Check Hocuspocus unload after a deletion that triggers no store.
- [ ] 2.2 Measure record reads during unrelated typing and release observers after use.
- [ ] 2.3 Check positive controls for complete rooms, conditional writes, and failed stores.
- [x] 2.4 Document detection, recovery, and a separately approved fork as a last resort.
- [x] 2.5 Record the compatibility decision without changing the format.
- [ ] 2.6 Check that a cached relationship cannot hide an unreadable change outside the document story.
- [ ] 2.7 Follow a split from the main document to a relationship. Reopen the last readable state after a failed save.

Run `bun test ./packages/pro/src/collaboration/__tests__/room-pending-updates.test.ts`. Before release, also run the [published compatibility checks](../../../docs/architecture/collaboration-compatibility.md) and [saved-room check](../../../docs/architecture/collaboration-storage-plan.md#test-a-saved-room-across-two-builds).
