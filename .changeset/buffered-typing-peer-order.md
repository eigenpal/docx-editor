---
'@docx-editor.dev/core': minor
---

Characters that you type at the same place as another participant keep the order in which you typed them. Hosts can pass `flushPendingInput: true` to `surface.setSelection()` to place the caret after pending typing commits. Fixes #2673
