---
'@docx-editor.dev/core': patch
---

Refused tracked and range edits now report the inner code that names the cause. A tracked deletion of a locked content control that holds a tracked change reports `edit.revision-unsupported`, and a tracked edit past the inline nesting limit reports `edit.resource-limit`. A plain replacement inside a tracked deletion or of part of a placeholder prompt also names its rule, and the editor explains these refusals in a sentence.
