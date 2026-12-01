---
'@docx-editor.dev/core': minor
---

The note editing bar names the open note by the number or symbol that the pages show, not by its internal id. Use the `getNoteDisplayMark` editor read to get that mark; `selectionChange` fires when a relayout changes the mark of the open note. An endnote that moves whole to the next page keeps its mark.
