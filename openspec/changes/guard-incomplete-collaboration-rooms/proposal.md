## Why

Yjs can apply a deletion before the insertion that explains it. The document can open, save, and reopen without a paragraph. A matching export digest only identifies the state that produced that export. Replacing the room from the export discards what Yjs still holds.

## What Changes

- Save out-of-order updates in their original generation, even when they trigger no change event.
- Keep the last complete export until the server can check and save the complete room.
- Check every live save, including saves between exports. Keep edits available for repair after a failure, even before the first write.
- Order stores and unloads for a live room. Recheck updates received during the final save, including updates without a change event.
- Refuse a generation change while an update waits. Continue to accept complete rooms.
- Check performance, recovery, storage errors, and the first store after recovery.

## Capabilities

### New Capabilities

- `collaboration-room-storage` — preserve received updates during storage, compaction, and migration.

### Modified Capabilities

None.

## Impact

The server extension and the direct compaction and migration functions check both Yjs queues. Existing storage adapters keep their conditional save contract. The [generation checks](../../../.collaboration/changes/keep-room-generation.json) and [storage checks](../../../.collaboration/changes/keep-pending-room-updates.json) change no room field or public signature.

This change protects received data. Paragraph placement after all updates arrive remains a [separate decision](../collaboration-paragraph-boundaries/proposal.md).
