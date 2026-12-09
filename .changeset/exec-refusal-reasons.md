---
'@docx-editor.dev/core': patch
---

A command that the document refuses, such as a section break over a locked content control, returns `locked` or `unsupported` with the reason, and the editor tells the reader why. Typing, delete, cut, and paste that the document refuses now return `ok: false` instead of `ok: true` with `changed: false`; `invalidArgs` and `notFound` stay for calls that the caller must change.
