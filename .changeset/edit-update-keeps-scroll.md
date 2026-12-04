---
'@docx-editor.dev/core': minor
---

An edit-mode document update from `replaceDocument` or `applyUpdate` keeps the scroll position when the editor has focus. `PaginatedSurface.setSelection` accepts `{ preventScroll: true }` to set the selection without scrolling to the caret. Fixes #2398
