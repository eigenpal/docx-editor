---
'@docx-editor.dev/pro': patch
---

A content control within a line stays and shows its placeholder text when two people each delete a different part of its value at the same time, and an undo returns the deleted text. Sessions no longer exchange updates without end when one person clears a control in which two others set values. Fixes #3363, fixes #3366, fixes #3419
