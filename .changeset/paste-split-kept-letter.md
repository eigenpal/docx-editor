---
'@docx-editor.dev/core': patch
'@docx-editor.dev/pro': patch
---

In a collaboration session, a paste of several paragraphs, list items, or a table now gives every replica the same paragraphs as a paste without collaboration. Before, characters that the pasted text shared with nearby or selected text could move to the wrong paragraph or show twice, and an undo of a paste over a selection could leave the joined text in the wrong paragraph. Fixes #2247
