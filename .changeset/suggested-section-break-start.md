---
'@docx-editor.dev/core': patch
---

Suggesting mode inserts continuous section breaks, and next-page breaks in sections that start another way. The break and the change to the following section are one tracked change. Reject removes the break and restores how that section started. Fixes #3087
