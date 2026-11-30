---
'@docx-editor.dev/core': minor
---

Deleting a selection that reaches past both ends of an inline content control now removes the control, and a deletion of all of its content inside its ends keeps it with its placeholder text instead of leaving it empty and invisible. `Range.delete()` follows the same rule. Fixes #2210
