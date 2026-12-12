---
'@docx-editor.dev/pro': minor
---

Add the `keepOriginalRevisions` option to document compare, which keeps the original's tracked changes and records the differences from its accepted text on top of them. Text that the original inserts and the revised document drops becomes a deletion inside that insertion, and the Compare documents dialog offers the option when the open document has tracked changes. Fixes #2852
