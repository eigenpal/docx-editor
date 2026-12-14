---
'@docx-editor.dev/docx-to-pdf': minor
---

PDF export defaults to `fidelityPolicy: 'best-effort'` and returns diagnostics. Pass `fidelityPolicy: 'strict'` to keep rejecting unsupported or approximate output, including missing glyphs.
