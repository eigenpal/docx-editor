---
'@docx-editor.dev/pro': patch
---

In a shared document, text typed over the placeholder of a content control now keeps every letter when two people type at once, and an undo returns the complete placeholder. Before, a letter that the text and the placeholder both had could be lost. Fixes #3497
