---
'@docx-editor.dev/docx-to-pdf': patch
---

PDF export draws each cell and paragraph border from the edge it shares with the shading it borders, so no strip of shading shows beside a thin border. Fixes #2802
