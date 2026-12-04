---
'@docx-editor.dev/core': patch
---

Backspace, Delete, and Cut now remove a `contentLocked` content control with the other selected text when the selection holds the whole control, also when the selection stops at one end of an inline control. A block-level `contentLocked` control now goes whole when the selection covers all of its paragraphs; a table cell or an unlocked control that it fills keeps an empty paragraph. Fixes #2344
