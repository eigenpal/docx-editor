## Context

Start with `[A][D]`. Alice types X after A and joins the paragraphs. Deliver the join first. The applied deletion can hide D while the insertion waits for X. A DOCX can show only `[A]`. In the original generation, delivery of X must recover `[AXD]`.

Undo can leave only a deletion waiting. Hocuspocus can then unload without running its usual store hook. The last unload check must read the live document.

## Generation checks

Reject migration before constructing a replacement. Preserve existing refusal reasons for a missing or stale export. For matching but incomplete state, return the existing `remote-apply-failed` code. Let a complete room compact or upgrade under the usual conditions.

## Planned store and unload checks

The [tasks](tasks.md) track these checks separately. A same-format load can still publish a partial export. An unload can still discard a pending deletion.

1. Check both kinds of waiting update with the existing Yjs adapter. Read the queue state and capture the bytes in the same synchronous step.
2. Keep the saved generation. A state-only write uses `export: null`. A waiting room can stay in this state indefinitely. Never infer completeness from a missing change event or a matching digest.
3. Validate applied content before saving. Between exports, use the canonical package materializer on the same document. Reuse the reader only for changes to a paragraph’s own inline text in the main document. Check the changed records and every record the reader rebuilds. Follow each parent chain to the main document root within the tree depth limit. Text can follow a split into another part even when the transaction changes only the original paragraph. A cached relationship can hide that text. Use a fresh reader for any other part or unknown change. Require the same pending insertion data. A different pending insertion can change visibility without a content event. A queued deletion affects the applied view only after Yjs applies it.
4. Discard the reader at the next full check, on conflict or error, and on unload. Force a full check of the first store after recovery. Keep the previous state and block unload when that check fails.

## Expected cost of the planned store checks

The extension can hold one additional reader per waiting room during an export interval. The first read builds its indexes. Subsequent typing reuses unaffected records. Every save of a waiting room must also pass the package writer. A text value can pass the in-memory check and fail XML serialization. Discard the partial bytes. Package output, Yjs encoding, and hashing still depend on room size. Full checks also run on unload.

The extension cannot recover updates a sender never delivered. A process failure before a successful store can lose unacknowledged edits. Repairs of already replaced generations require independent backups. [Detect and recover a waiting room](../../../docs/site/content/pro/collaboration-server.mdx#rooms-that-wait-for-updates) before you change formats.
