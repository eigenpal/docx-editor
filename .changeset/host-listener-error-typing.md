---
'@docx-editor.dev/core': patch
---

A `change` listener that throws no longer types buffered keys twice or drops the Enter or command that follows them, and other participants still receive the edit. The listener's error reaches the caller after the edit completes. Fixes #2683
