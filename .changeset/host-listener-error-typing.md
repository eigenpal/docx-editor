---
'@docx-editor.dev/core': patch
---

A `change` listener that throws no longer types buffered keys twice or drops the Enter or command that follows them, and other participants still receive the edit. Errors from document change or fit-zoom selection listeners no longer prevent further edits after a peer update. Fixes #2683
