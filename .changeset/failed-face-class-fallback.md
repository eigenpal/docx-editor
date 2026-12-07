---
'@docx-editor.dev/core': patch
---

A font face that fails to load now measures and paints in the fallback face of its family's class when a font source supplies that face, so the editor and PDF export break those lines in the same places. In both, a face that would use the failed face, such as regular italic, draws in the same fallback face, and the other faces keep the family's own files. Fixes #2662
