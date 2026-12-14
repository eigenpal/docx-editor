---
'@docx-editor.dev/editor-api': patch
---

Tracked replacements can add paragraphs after an inline content control they delete in full. The editor rejects paragraph breaks inside an inline control with `edit.indivisible-content`. Fixes #2783
