---
'@docx-editor.dev/core': patch
'@docx-editor.dev/i18n': patch
---

Row and column inserts and deletes now work in a table that holds a locked content control, away from that control. An edit that the lock does not allow is refused with code `locked` and a translated reason. Fixes #2413
