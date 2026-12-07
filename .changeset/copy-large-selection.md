---
'@docx-editor.dev/core': patch
---

Copying a large selection no longer blocks the page while the editor builds the rich clipboard format. The copy writes plain text at once and adds the formatted copy when it is ready; a paste before then gets the plain text. Fixes #2633
