---
'@docx-editor.dev/core': patch
'@docx-editor.dev/i18n': patch
---

Adding a link to part of an inline content control no longer splits the control or changes its data-bound value. The link goes inside a rich text control, and the editor refuses it in a plain text control. Custom nodes inserted in a control follow the same rule. When the selection cannot hold a link, the link popup no longer blames the address. Fixes #3281
