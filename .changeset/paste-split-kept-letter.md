---
'@docx-editor.dev/core': patch
'@docx-editor.dev/pro': patch
---

In a collaboration session, a paste of two or more paragraphs, list items, or a table, at the caret or over a selection, in editing or suggesting mode, gives every replica the same paragraphs as the same paste without collaboration, and its undo restores the paragraphs it joined. Before, characters that the pasted text shared with the existing or the selected text could move to the wrong paragraph or show twice. Fixes #2247
