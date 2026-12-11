---
'@docx-editor.dev/core': patch
---

Changing a chart's type keeps each series' data labels, data points, trendlines, and error bars when the new type supports them, and drops only the label positions and parts it cannot hold. Fixes #2844
