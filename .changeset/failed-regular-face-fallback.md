---
'@docx-editor.dev/core': patch
---

When a font source declares a face but fails to load it, text in that face falls back instead of using another weight or style of the family, so regular text no longer measures, paints, or exports in the bold face. Each such face failure reaches `onFontError` once per load. Fixes #2598
