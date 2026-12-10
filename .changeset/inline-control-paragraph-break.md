---
'@docx-editor.dev/core': patch
---

The editor refuses Enter, a page or section break, a table, and a paste with paragraph breaks inside an inline content control, with a reason, in editing and suggesting mode. These edits no longer split the control into two controls with the same `w:id`, and a break at either edge of the control still goes beside it.
