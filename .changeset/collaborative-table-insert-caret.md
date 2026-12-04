---
'@docx-editor.dev/core': patch
---

In a collaboration session, text typed after inserting a table, a row, or a column goes into the new cell instead of being lost. Typing at a caret whose paragraph no longer exists is refused with a reason. Fixes #2435
