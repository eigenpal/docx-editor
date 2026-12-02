---
'@docx-editor.dev/core': minor
---

`paste`, `pasteWithoutFormatting`, and `insertTable` accept a `historyGroup`, so a paragraph split followed by a paste or a table is one undo step, also in collaboration. In collaboration, a rich or chart paste without a group is its own undo step and no longer joins the edits before it. Fixes #2246
