---
'@docx-editor.dev/core': patch
---

An edit over a whole block content control no longer leaves placeholder text in the document, and it works when the control holds more than one paragraph. In suggesting mode, the control stays until you accept or reject the change, so Reject restores it. Fixes #3470 and #3471
