---
'@docx-editor.dev/core': patch
---

A tracked deletion over an inline content control that holds one end of a bookmark or other range no longer splits the range on accept. An unlocked control keeps its range ends and only its content is proposed for deletion; any other such control refuses the deletion. A tracked deletion over a control that holds an `sdtLocked` or `sdtContentLocked` control is refused, as an untracked deletion is.
