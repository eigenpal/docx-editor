---
'@docx-editor.dev/core': patch
---

A refresh update, an undo on a shared store, or a collaborator's edit no longer runs its layout pass inside the task that applies it. While that pass is pending, `snapshot()`, `can()`, `isActive()`, and `getSelectedTable()` answer from the last finished layout, and the editor notifies again when the pass publishes. Fixes #2392
