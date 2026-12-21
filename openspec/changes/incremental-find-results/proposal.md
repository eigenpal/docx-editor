## Why

A local edit repeats matching and frame discovery across every paragraph, even when only one paragraph changed.

## What Changes

Reuse the last single-query answer for adjacent local edits. Read the remaining suffix when results no longer fill the limit. Use full scans for uncertain or mixed stories.

## Capabilities

### New Capabilities

- `incremental-find-results` — Find after a body edit.

## Impact

Keep existing public APIs, saved document formats, and collaboration operations. Use generated documents for work checks. Follow the [engine plan](../incremental-document-reads/roadmap.md).
