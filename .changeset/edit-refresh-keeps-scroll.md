---
'@docx-editor.dev/core': minor
---

An edit-mode document refresh keeps the scroll position when it restores the caret. `setSelection` takes a `preventScroll` option that sets the selection without a scroll. Fixes #2407
