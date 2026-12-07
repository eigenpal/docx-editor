---
'@docx-editor.dev/core': minor
---

Ctrl+Up goes to the start of the paragraph, then to the previous paragraph, and Ctrl+Down goes to the next paragraph. Alt+Up and Alt+Down (Option on macOS) go to the start or end of the paragraph, and Shift extends the selection. Ctrl+Home and Ctrl+End, and Cmd+Up and Cmd+Down on macOS, still go to the start or end of the document. `NavigationCommand` adds `paragraphStart`, `nextParagraphStart`, and `paragraphEnd`. Fixes #2636
