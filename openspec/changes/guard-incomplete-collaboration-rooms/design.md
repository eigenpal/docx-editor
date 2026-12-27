## Context

Start with `[A][D]`. Alice types X after A and joins the paragraphs. Deliver the join first. The applied deletion can hide D while the insertion waits for X. A DOCX can show only `[A]`. In the original generation, delivery of X must recover `[AXD]`.

Undo can leave only a deletion waiting. Hocuspocus can then unload without running its usual store hook. The last unload check must read the live document.

## Generation checks

Reject migration before constructing a replacement. Preserve existing refusal reasons for a missing or stale export. For matching but incomplete state, return the existing `remote-apply-failed` code. Let a complete room compact or upgrade under the usual conditions.

## Store and unload checks

1. Check both kinds of waiting update with the existing Yjs adapter. Read the queue state and capture the bytes in the same synchronous step.
2. Keep the saved generation. A state-only write uses `export: null`. A waiting room can stay in this state indefinitely. Never infer completeness from a missing change event or a matching digest.
3. Validate applied content before saving. Reuse the canonical package reader for a paragraph’s own text in the main document. A complete room can also reuse it for text marks and deletions. The registry tracks the affected paragraphs, including indirect readers. Check the parent chain of each rebuilt record. Read the room again if a chain leaves the main document or no longer reaches its root.
4. Discard the reader at the next full check, on conflict or error, and on unload. Force a full check of the first store after recovery. Keep the previous state and block unload when that check fails.

## Reconnect during a save

The last snapshot must follow the host's unload hooks. A participant can send a deletion while another hook waits, then leave before it returns. Hocuspocus can finish the original unload without starting another one. Keep the admission and load checks first. A host that calls the hooks directly must run the final save last.

The host can register more hooks in `onConfigure` after the storage extension configures its save. Verify the final position on room load and disconnect. Checking the last entry takes constant time. Only rebuild the list when the order changes. Once Hocuspocus selects the hooks for an unload, a repair only protects the next attempt. Stop an unsafe unload and retain the live room for retry.

Start with `[A][D]`. One replica sends Y before X. The last participant leaves. The server saves the waiting room. Storage commits the bytes but delays its reply. Another replica connects with X. The live document shows `[AXY][D]`.

Two independent saves can both compare against the original state. A conditional adapter rejects the second save as a conflicting writer. An adapter that ignores the condition can commit an older snapshot last. The saved DOCX can still show the correct text while the room waits for X.

Order the store and unload hooks for each live document. Finish the previous save and its bookkeeping before choosing the next snapshot, replacement digest, and export. Read the latest state at that point. Let unrelated rooms proceed. Preserve a storage error for the caller. A later save must still check ownership. A real conflict stops writes from the superseded room.

Ordering the calls alone misses a second case. The reconnecting participant can send a pending deletion and leave while the original unload waits. No content event or second store hook need follow. Before completing the unload, account for changes to **both** pending queues during the save. A boolean waiting flag can stay true across distinct updates. A state vector can stay unchanged too.

Check delayed replies and delayed writes separately. Prove that the live room received each update before releasing storage. Reload the stored state without replaying those updates. Supply only their missing predecessors. Compare the resulting paragraph order and text with the commands. Check deletion coverage separately. A later edit can hide a lost deletion in the rendered text.

## Export failure without a missing update

The retry applies to a live document. A background export can report the same error for an unopened room. In that case, recovery depends on the stored state and available backups.

Export failure and missing updates are separate conditions. A peer can supply invalid paragraph text with both Yjs queues empty. Another participant can still edit a different paragraph. The previous snapshot can open but it lacks the second edit.

Keep a failed check as unsaved work once a participant seeds the room, even before the first write. A previously saved room or an earlier write failure also requires a retry. Clear the last check time. Recheck the next store, even during the export interval. Refuse unload while repair remains necessary. An empty room with no pending work can still close.

A state-only write replaces the recovery copy. Check the applied package with the DOCX writer before each write. Discard the temporary output between scheduled exports. A fresh reader supplies each published export. A blocked unload protects edits only while the process remains available.

## Costs and limits

Keep one active save and at most one queued save per live document. Merge overlapping requests before the queued save starts. An unload that arrives behind an active save must recheck the document. The active save can clear the dirty flag after a later edit arrives.

Observe transactions only while the final save runs. Remove the observer on success, failure, or conflict. If another transaction arrives, repeat the check or let the queued save perform it. A duplicate update can cause another check without another write. Never skip a deferred export or the first complete export after recovery. Continued edits or a stalled storage adapter can delay unload. This ordering assumes that the storage promise covers the write. Use a single owner and conditional writes across processes.

Keep recovery obligations separate from reader lifetime. Limit each extension to 16 readers and 32 MiB of last encoded input across those readers. The byte limit measures encoded input. Actual memory use can be higher. Remove the least recently used readers first. Never keep an oversized reader. A cache miss requires a fresh read. Release readers on error, conflict, room replacement, unload, and shutdown.

A new pending insertion can change visible records without a Yjs event. Recheck the pending update identity and whether any predecessor is missing. Require a fresh read for structural changes, metadata, other parts, and histories while updates wait. Encoding and the DOCX writer still run on the server thread. Measure delivery, validation, and unload separately, including the first edit after undo and redo.

Every save of a waiting room must also pass the package writer. A text value can pass the in-memory check and fail XML serialization. Discard the partial bytes. Package output, Yjs encoding, and hashing still depend on room size. The last store and unload can each run a full check. The second check can find identical bytes and skip the write. Count reads separately from storage calls.

Deploy the compaction and migration checks together with the unload and export checks. Test the exact server revision and storage adapter. A matching room format does not protect pending edits. Keep waiting rooms out of unverified startup jobs and recover on isolated copies.

The extension cannot recover updates a sender never delivered. A process failure before a successful store can lose unacknowledged edits. Repairs of already replaced generations require independent backups. [Detect and recover a waiting room](../../../docs/site/content/pro/collaboration-server.mdx#rooms-that-wait-for-updates) before you change formats.
