## Why

Extending a selection over a table of contents copies every selected paragraph ID. Undo and Redo can also rebuild complete indexes for each temporary removal.

## What Changes

Share the existing paragraph positions and the coverage rule for both ends of a range. Retain a limited number of node lookups, including missing nodes, for recent source parts. Keep removal validation and the current selection checks.

## Capabilities

### New Capabilities

- `covered-toc-reads` — Bound the work to check tables of contents in a selection.

## Impact

The write guard, deletion planner, and clipboard use the same paragraph boundaries. Public APIs, shared operations, and document formats stay the same. Follow the [read roadmap](../incremental-document-reads/roadmap.md).
