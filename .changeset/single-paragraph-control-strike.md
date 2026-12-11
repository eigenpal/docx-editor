---
'@docx-editor.dev/core': patch
---

A tracked deletion over an inline content control that holds one end of a bookmark or other range no longer splits the range on accept. An unlocked control keeps its range ends and only its content is proposed for deletion, and any other such control, or one that holds an `sdtLocked` or `sdtContentLocked` control, refuses the deletion.
