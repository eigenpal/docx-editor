---
'@docx-editor.dev/core': patch
---

You can move a whole table with the keyboard. Press Up or Down while the table select handle has focus, or press the row-move keys while the whole table is selected. Each move passes one paragraph or table and is one undo step. The table can enter a block-level content control and stop between its paragraphs, by key or by drag, and a locked control stops it. At the top or the bottom of its story, the key says why the table stays. Fixes #2354
