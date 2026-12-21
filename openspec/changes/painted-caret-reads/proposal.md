## Why

A paste can split one paragraph across many pages. The editor knows the caret line before it updates the native selection. A second search can inspect every painted word.

## What Changes

Pass the resolved caret through the same selection write. Confirm the current painted line and the returned model position. Keep the complete lookup for ambiguous positions and absent content. Check paste and the next key separately.

## Capabilities

### New Capabilities

- `painted-caret-reads` — Reuse the painted text line for native selection.

## Impact

Keep existing public APIs, saved document formats, and collaboration operations. Use generated documents for work checks. Follow the [engine plan](../incremental-document-reads/roadmap.md).
