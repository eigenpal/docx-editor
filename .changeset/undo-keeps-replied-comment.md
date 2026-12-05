---
'@docx-editor.dev/pro': minor
---

In collaboration, an undo of a comment that another participant replied to, or deleted, changes nothing, so the replies keep their thread. An undo of the first comment or first reply keeps the comment parts for other participants. `isNewCommentJournal` in `@docx-editor.dev/core/collaboration/replication` tells a collaboration port which journal adds one comment and nothing else.
