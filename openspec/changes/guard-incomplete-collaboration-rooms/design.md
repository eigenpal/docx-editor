## Context

Start with `[A][D]`. Alice types X after A and joins the paragraphs. Deliver the join first. The applied deletion can hide D while the insertion waits for X. A DOCX can show only `[A]`. In the original generation, delivery of X must recover `[AXD]`.

Undo can leave only a deletion waiting. Hocuspocus can then unload without running its usual store hook. The last unload check must read the live document.

## Generation checks

Reject migration before constructing a replacement. Preserve existing refusal reasons for a missing or stale export. For matching but incomplete state, return the existing `remote-apply-failed` code. Let a complete room compact or upgrade under the usual conditions.

## Store and unload checks

1. Check both kinds of waiting update with the existing Yjs adapter. Read the queue state and capture the bytes in the same synchronous step.
2. Keep the saved generation. A state-only write uses `export: null`. A waiting room can stay in this state indefinitely. Never infer completeness from a missing change event or a matching digest.
3. Validate applied content before saving. Between exports, use the canonical package materializer on the same document. Reuse the reader only for changes to a paragraph’s own inline text in the main document. Check the changed records and every record the reader rebuilds. Follow each parent chain to the main document root within the tree depth limit. Text can follow a split into another part even when the transaction changes only the original paragraph. A cached relationship can hide that text. Use a fresh reader for any other part or unknown change. Require the same pending insertion data. A different pending insertion can change visibility without a content event. A queued deletion affects the applied view only after Yjs applies it.
4. Discard the reader at the next full check, on conflict or error, and on unload. Force a full check of the first store after recovery. Keep the previous state and block unload when that check fails.

## Reconnect during a save

The last snapshot must follow the host's unload hooks. A participant can send a deletion while another hook waits, then leave before it returns. Hocuspocus can finish the original unload without starting another one. Keep the admission and load checks first. A host that calls the hooks directly must run the final save last.

The host can register more hooks in `onConfigure` after the storage extension configures its save. Verify the final position on room load and disconnect. Checking the last entry takes constant time. Only rebuild the list when the order changes. Once Hocuspocus selects the hooks for an unload, a repair only protects the next attempt. Stop an unsafe unload and retain the live room for retry.

Start with `[A][D]`. One replica sends Y before X. The last participant leaves. The server saves the waiting room. Storage commits the bytes but delays its reply. Another replica connects with X. The live document shows `[AXY][D]`.

Two independent saves can both compare against the original state. A conditional adapter rejects the second save as a conflicting writer. An adapter that ignores the condition can commit an older snapshot last. The saved DOCX can still show the correct text while the room waits for X.

Order the store and unload hooks for each live document. Finish the previous save and its bookkeeping before choosing the next snapshot, replacement digest, and export. Read the latest state at that point. Let unrelated rooms proceed. Preserve a storage error for the caller. A later save must still check ownership. A real conflict stops writes from the superseded room.

Ordering the calls alone misses a second case. The reconnecting participant can send a pending deletion and leave while the original unload waits. No content event or second store hook need follow. Before completing the unload, account for changes to **both** pending queues during the save. A boolean waiting flag can stay true across distinct updates. A state vector can stay unchanged too.

Check delayed replies and delayed writes separately. Prove that the live room received each update before releasing storage. Reload the stored state without replaying those updates. Supply only their missing predecessors. Compare the resulting paragraph order and text with the commands. Check deletion coverage separately. A later edit can hide a lost deletion in the rendered text.

## Costs and limits

Keep one active save and at most one queued save per live document. Merge overlapping requests before the queued save starts. An unload that arrives behind an active save must recheck the document. The active save can clear the dirty flag after a later edit arrives.

Observe transactions only while the final save runs. Remove the observer on success, failure, or conflict. If another transaction arrives, repeat the check or let the queued save perform it. A duplicate update can cause another check without another write. Never skip a deferred export or the first complete export after recovery. Continued edits or a stalled storage adapter can delay unload. This ordering assumes that the storage promise covers the write. Use a single owner and conditional writes across processes.

The extension can hold one additional reader per waiting room during an export interval. The first read builds its indexes. Ordinary typing can reuse unaffected records while the pending insertion stays the same. A new pending insertion can change visible records without a Yjs event. Invalidate the reader in that case. Measure new pending insertions separately from typing with one missing update.

Every save of a waiting room must also pass the package writer. A text value can pass the in-memory check and fail XML serialization. Discard the partial bytes. Package output, Yjs encoding, and hashing still depend on room size. The last store and unload can each run a full check. The second check can find identical bytes and skip the write. Count reads separately from storage calls.

Deploy the compaction and migration checks together with the unload and export checks. Test the exact server revision and storage adapter. A matching room format does not protect pending edits. Keep waiting rooms out of unverified startup jobs and recover on isolated copies.

The extension cannot recover updates a sender never delivered. A process failure before a successful store can lose unacknowledged edits. Repairs of already replaced generations require independent backups. [Detect and recover a waiting room](../../../docs/site/content/pro/collaboration-server.mdx#rooms-that-wait-for-updates) before you change formats.
