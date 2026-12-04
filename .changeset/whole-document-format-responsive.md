---
'@docx-editor.dev/core': patch
---

Formatting a whole long document, such as Select All followed by Bold, no longer blocks the page for seconds. Pages after the screen finish laying out in the background, and a tracked format change over many runs updates the review queue in linear time. Fixes #2323
