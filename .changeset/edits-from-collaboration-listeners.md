---
'@docx-editor.dev/pro': minor
'@docx-editor.dev/core': minor
---

Edits that an app makes in a listener now reach the room before the call returns, also while another collaboration change is reported, and undo and redo reach the editor and the room as one change. A custom `CollaborationDocumentPort` can implement `afterPendingJournals`, which tells the session when an edit ends without a journal.
