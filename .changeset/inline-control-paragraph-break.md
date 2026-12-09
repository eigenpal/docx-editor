---
'@docx-editor.dev/core': patch
---

Enter, a page or section break, a table, and a paste with paragraph breaks inside an inline content control are now refused with a reason, in editing and suggesting mode. Before, they split the control into two controls with the same `w:id`. A break at either edge of the control still goes beside it.
