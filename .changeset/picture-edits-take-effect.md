---
'@docx-editor.dev/core': patch
'@docx-editor.dev/i18n': patch
---

Replace, crop, rotate, and flip now change pictures that a document stores with alternate content, and pictures without a saved transform. Pictures in alternate content also show their saved rotation and flips. A picture that stands in for other content refuses these edits with a reason. Replace also refuses a picture with a resize lock when it suggests changes, and reports the lock before it runs.
