---
'@docx-editor.dev/core': patch
---

A `change` listener that throws no longer types buffered keys twice or drops the Enter or command that follows them, and other participants still receive the edit. Both participants can continue editing after a listener throws while receiving an update. Fixes #2683
