## Why

The first pages can omit a bookmark destination. A column break can leave an empty continuation before the next break.

## What Changes

Resolve leading breaks before moving the caret. Preserve the selection when a later layout reveals its position.

## Capabilities

### New Capabilities

- `navigation-during-opening` — Stable text destinations.

## Impact

Keep existing public APIs, saved document formats, and collaboration operations. Use generated documents for work checks. Follow the [engine plan](../incremental-document-reads/roadmap.md).
