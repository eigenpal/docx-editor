## Why

Independent callers can repeat a full traversal even when every lookup hits a cache. Agents need to find the owner of a read and verify its cost.

## What Changes

- Centralize discovery, work budgets, and measurement in development tools. Keep typed reads and storage in their owning modules.
- Warn when code bypasses an existing index or a measured read exceeds its work limit.
- Compare optimized reads with independent reference results. Check work in CI and visible latency in a controlled browser.
- Start with leading-break navigation. Use the [delivery plan](roadmap.md) to coordinate action profiling and independent engine changes.

## Capabilities

### New Capabilities

- `incremental-document-reads` — ownership, reuse, and bounded navigation.
- `editor-action-profiling` — lint warnings, measured work limits, and optional timing for individual reads.

### Modified Capabilities

None. Preserve the [canonical engine](../typed-ooxml-paragraph-editor/proposal.md) and [typing requirements](../sub-frame-large-document-typing/proposal.md).

## Impact

The [spike](../../../scripts/bench/README.md#document-reads) runs only in development. The planned production change affects layout navigation. Public APIs, saved content, and collaboration protocols stay unchanged.
