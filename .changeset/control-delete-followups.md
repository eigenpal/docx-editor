---
'@docx-editor.dev/core': patch
---

Deleting all of the content of an inline content control that holds a checkbox control now shows the control's placeholder text wherever the checkbox sits, and `Range.delete()` over exactly an inline checkbox glyph removes the checkbox control, as the editor does. A Backspace or Delete that a content control lock refuses now announces that the content is locked.
