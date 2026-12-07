---
'@docx-editor.dev/core': patch
---

A `change` listener that throws no longer types buffered keys twice or drops the Enter or command that follows them, and other participants still receive the edit. An error in another participant's listener no longer interrupts the sender’s edit. Fixes #2683
