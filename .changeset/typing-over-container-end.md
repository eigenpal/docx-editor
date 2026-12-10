---
'@docx-editor.dev/core': minor
---

Text typed over the end or start of a hyperlink, content control, or editable field result now stays inside it letter by letter, also over your own pending insertion, in editing and suggesting modes. A caret placed at the end of a hyperlink still types after it, and the new `TextInsertionBias` type names the side that inserted text joins.
