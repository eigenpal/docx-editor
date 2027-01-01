---
'@docx-editor.dev/core': minor
---

Text, tabs, and breaks that replace a selection directly before a content control now stay outside the control, and a placeholder inside the selection is removed with its control. Text typed at the edge of a tracked deletion inside a control is no longer added to the deleted text, and typing continues after Enter replaces commented text or a note reference. Fixes #3431, fixes #3432
