---
'@docx-editor.dev/core': patch
---

A large document shows its first page sooner. The editor asks for the fonts of the first pages before the first paint, and asks for the fonts of later pages before it lays those pages out. Layout cache keys also hash less text per paragraph. Fixes #2590
