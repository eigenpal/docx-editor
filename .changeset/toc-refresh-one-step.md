---
'@docx-editor.dev/core': patch
---

A table of contents refresh is one undo step, also when new rows move the headings and the page numbers take more than one pass. In suggesting mode, `refreshToc` is refused with a reason instead of writing untracked rows. Fixes #2548
