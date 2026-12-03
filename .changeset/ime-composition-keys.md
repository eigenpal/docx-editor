---
'@docx-editor.dev/core': patch
---

While an input method composition is active, Backspace, Delete, Enter, Tab, and Escape now act only on the composition. Backspace that empties a composition no longer deletes the character before it, Enter that commits one no longer splits the paragraph, and a Tab or arrow key that commits one still does its own action. Fixes #2226
