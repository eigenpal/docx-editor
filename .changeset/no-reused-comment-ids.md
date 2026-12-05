---
'@docx-editor.dev/core': patch
---

In a collaboration room, a new comment no longer takes the id of a comment that your session saw before it was deleted, so undo or an offline participant cannot bring back a second comment with the same id. A session can still take the id of a comment that it never saw: one deleted before the session opened, or one added and deleted while the session was offline or waiting for updates, and received in one sync.
