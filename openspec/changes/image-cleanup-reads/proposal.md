## Why

Deleting or replacing a picture checks whether its part still uses the image relationship. The cleanup reads the whole unchanged part twice to answer that one question.

## What Changes

Use the first answer for both cleanup steps while the part keeps the same root. Check again when the part changes or goes away. A shared relationship, or a second relationship to the same media, can require more reads.

## Capabilities

### New Capabilities

- `image-cleanup-reads` — Each image cleanup checks the previous relationship once.

## Impact

Keep existing public APIs, saved document formats, and collaboration operations. Keep the scan limits. Use generated documents for work checks. Follow the [engine plan](../incremental-document-reads/roadmap.md).
