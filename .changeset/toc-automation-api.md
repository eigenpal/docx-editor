---
'@docx-editor.dev/editor-api': minor
---

Add `document.tablesOfContents` to the automation API. You can read the switches of each table of contents, get its range, delete it, and update its page numbers from measured pagination; `add()`, `markTocEntry()`, and property writes fail with `NotSupported`. Fixes #2612
