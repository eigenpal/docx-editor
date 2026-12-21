## Why

Model checks can miss a stale first page or a misplaced caret after a large paste.

## What Changes

Use a generated document in a production browser build. Measure opening, a 50,000-character paste, and the next key separately. Verify visible text, caret geometry, and Undo.

## Capabilities

### New Capabilities

- `large-input-feedback` — Verify visible opening and large input.

## Impact

Keep existing public APIs, saved document formats, and collaboration operations. Use generated documents for work checks. Follow the [engine plan](../incremental-document-reads/roadmap.md).
