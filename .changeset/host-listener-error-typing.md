---
'@docx-editor.dev/core': patch
---

A `change` listener that throws no longer types buffered keys twice, and other participants still receive the edit. The listener's error reaches the caller after the edit completes. Fixes #2683
