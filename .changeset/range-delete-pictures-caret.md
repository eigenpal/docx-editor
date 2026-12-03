---
'@docx-editor.dev/core': patch
---

The caret goes after an inserted picture, so typed text follows it. Deleting a selection now removes the floating pictures and empty simple fields inside it, and Select All then Delete removes a covered table of contents and tables with vertically merged cells. Fixes #2301, #2302, #2303
