---
'@docx-editor.dev/pro': minor
---

When a participant undoes a comment that other participants replied to, the replies, their anchors, and their thread entries go with the comment on every replica, so saved documents hold no replies without a parent. Collaboration ports can implement the optional `CollaborationDocumentPort.removeCommentReplies` method for this.
