---
'@docx-editor.dev/core': patch
---

Inserting or converting a footnote or endnote adds the note reference and note text styles when the document does not define them, so the reference number is superscript. A document without a styles part gets a new styles part that holds these styles. Fixes #2230
