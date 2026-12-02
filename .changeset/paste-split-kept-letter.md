---
'@docx-editor.dev/core': patch
'@docx-editor.dev/pro': patch
---

In a collaboration session, a paste of several paragraphs, list items, or a table now gives every replica the same paragraphs as a paste without collaboration. Before, characters that the pasted text shared with nearby or selected text could move to the wrong paragraph or show twice. Undo of such a paste now restores the joined paragraphs, and undoing again after a redo of chained splits no longer hides moved text. Fixes #2247
