## Why

Each chart control read chart data and formatting, including the workbook, during a toolbar render.

## What Changes

Share one parsed chart model when deriving selection state. Read workbook data for data edits and full public queries only.

## Capabilities

### New Capabilities

- `selected-chart-reads` — Reuse selected chart information.

## Impact

Keep existing public APIs, saved document formats, and collaboration operations. Use generated documents for work checks. Follow the [engine plan](../incremental-document-reads/roadmap.md).
