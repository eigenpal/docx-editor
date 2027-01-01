---
'@docx-editor.dev/core': patch
---

Typing next to a content control now works when hidden deleted text touches it. Typing or pasting over content directly before or after a placeholder no longer replaces the placeholder, and Backspace deletes text typed directly before a control. Fixes #3374, fixes #3375, fixes #3376
