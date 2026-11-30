---
'@docx-editor.dev/core': patch
---

Deleting a selection that covers a whole inline content control and more now removes the control, and an inline control left empty shows its placeholder text instead of disappearing. `Range.delete()` over exactly a control's content keeps the control and shows its placeholder text. Fixes #2210
