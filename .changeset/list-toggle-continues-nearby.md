---
'@docx-editor.dev/core': patch
---

The bullet and numbered list commands now continue a nearby list of the same kind: the item directly below, or an earlier list the command created, across plain paragraphs, tables, and breaks. A numbered item after one plain paragraph shows the next number instead of restarting at 1. Fixes #2564
