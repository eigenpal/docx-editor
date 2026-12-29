---
'@docx-editor.dev/pro': minor
---

Listener edits reach the room before the call returns, and each undo or redo sends one update. Custom `CollaborationDocumentPort` implementations can use `afterPendingJournals` to report when an edit ends without a journal.
