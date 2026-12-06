---
'@docx-editor.dev/core': patch
---

Character formatting toggles such as Bold and Italic, and the toolbar's character formatting values, now read only the text a format changes. Over a selection that includes a table of contents, a refreshed one included, or an absolute position tab, the first press formats the other text and shows as on, and the second press clears it. Fixes #2561
