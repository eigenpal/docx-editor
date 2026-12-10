---
'@docx-editor.dev/core': patch
---

Vertically merged table cells draw each row's own side borders and the last row's bottom border, keep the side spacing of their first row, and a merge that fits on a page no longer breaks early. Rows share their largest bottom cell margin, centered cells align anchored drawings with their text, and metafile pictures no longer show a dark bar where a bitmap's source area overreaches it. Fixes #2795, #2796, #2797, #2798, #2799, #2800, #2806
