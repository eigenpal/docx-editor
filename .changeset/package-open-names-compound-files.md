---
'@docx-editor.dev/core': minor
---

A package read now refuses a compound file with `legacy-binary-format` or `password-protected` instead of `inflate-error`, and the editor shows a message for a legacy `.doc` or a password-protected `.docx`. Packages with `\` entry names or percent-encoded relationship targets now open, a name that is percent-encoded twice is refused, and the editor opens a zero-byte document as a blank document.
Fixes #2714
Fixes #2715
