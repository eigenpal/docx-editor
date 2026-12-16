---
'@docx-editor.dev/pro': minor
---

In collaboration, an undo of a comment that another participant replied to, or deleted, changes nothing, and an undo of the first comment or first reply keeps the comment parts, so replies keep their thread. `isNewCommentJournal` in `@docx-editor.dev/core/collaboration/replication` tells a collaboration port which journal adds one comment or reply and nothing else.
