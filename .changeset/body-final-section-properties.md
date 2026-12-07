---
'@docx-editor.dev/core': patch
---

A saved document body keeps one final section properties element (`w:sectPr`) as its last child when collaborators add it at the same time, for example when two people remove the same last section break. Fixes #2573
