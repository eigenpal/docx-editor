---
'@docx-editor.dev/core': patch
---

Inserting a page break ends its paragraph, so the caret and the next typed or composed text start on the next page, and `exec` reports a break that locked content refuses. Ctrl+Enter or Cmd+Enter pressed during an input method composition inserts the break after the composed text. Fixes #2286
