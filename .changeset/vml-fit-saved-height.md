---
'@docx-editor.dev/core': patch
---

A VML text box that fits its text now saves the height that it is shown at, instead of its authored height. A save before the document's fonts finish loading keeps the authored height. Fixes #2448.
