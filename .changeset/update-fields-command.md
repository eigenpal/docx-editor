---
'@docx-editor.dev/core': minor
---

Add the `updateFields` command, the Update field and Update all fields context menu rows, and F9 to update stale REF, NOTEREF, and PAGEREF results as one undo step. A document that sets `w:updateFields` or marks a field dirty shows a notice that offers the update, and the editor never updates fields on open. Fixes #2611
