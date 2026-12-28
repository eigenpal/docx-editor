---
'@docx-editor.dev/pro': minor
'@docx-editor.dev/core': minor
---

Edits that an app makes in a listener now reach the room before the call returns, also while another collaboration change is reported. Undo and redo now reach the editor and the room as one change. A custom `CollaborationDocumentPort` can implement `afterPendingJournals` to get a remote change as soon as its own transaction ends.
