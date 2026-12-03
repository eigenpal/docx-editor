---
'@docx-editor.dev/core': patch
---

`setAlignment` refuses a missing or unknown `align` value instead of saving an empty `w:jc`, and `can()` reports the same refusal. `can()` also refuses an unknown chart type for `insertChart` and `setChartType`. Fixes #2320
