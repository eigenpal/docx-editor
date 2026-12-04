---
'@docx-editor.dev/core': patch
---

Typing or pasting over the whole content of a `contentLocked` content control now replaces the control with the new text, and an unlocked control around it stays. Backspace and Delete over a locked control that fills an unlocked control keep the unlocked control, emptied. Fixes #2402
