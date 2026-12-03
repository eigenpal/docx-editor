---
'@docx-editor.dev/core': patch
---

A table of contents written as a simple field (`w:fldSimple`) is detected, read-only, and refreshable. A refresh rewrites it as a complex field that holds one paragraph per entry. Fixes #2316
