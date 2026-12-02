---
'@docx-editor.dev/core': patch
---

In a collaboration session, every replica shows the same paragraphs as a local edit after an edit that splits a paragraph, such as a paste of several paragraphs, list items, or a table, or Enter. Before, characters that the moved text shared with nearby or selected text could go to the wrong paragraph or show twice. Undo of a paste over a selection restores the joined paragraphs, and an undo after a redo of chained splits keeps the moved text in view. Fixes #2247
