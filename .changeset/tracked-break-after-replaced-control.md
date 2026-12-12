---
'@docx-editor.dev/core': patch
'@docx-editor.dev/editor-api': patch
---

With `TrackMineOnly`, a replacement that strikes a whole inline content control, such as one over all of a prompt, can contain paragraph breaks. The new paragraphs follow the struck control. A break in text that goes into a control that keeps its content refuses with `edit.indivisible-content`, also in a tracked replacement inside the control, so the control does not split into two controls with one ID. The same rules apply to a script that writes in an editor in suggesting mode.
