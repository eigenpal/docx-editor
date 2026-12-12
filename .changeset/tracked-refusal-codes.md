---
'@docx-editor.dev/core': patch
---

Refused tracked and range edits report a `debugInfo.innerError.code` that names the cause, and the editor explains them in a sentence. A tracked deletion of a locked content control that holds a tracked change, and a plain replacement inside a tracked deletion, now fail with `NotImplemented` and `edit.revision-unsupported` instead of `GeneralException` or `InvalidArgument`.
