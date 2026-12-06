---
'@docx-editor.dev/core': minor
'@docx-editor.dev/telemetry': minor
---

The `document.open` diagnostic reports `firstPageMs`, the time from the start of an open to the first paint of a laid-out page. For a large document this is much earlier than `durationMs`, which ends when the whole document is laid out. Fixes #2580
