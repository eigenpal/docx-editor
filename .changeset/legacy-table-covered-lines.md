---
'@docx-editor.dev/core': patch
---

Before compatibility mode 15, a page- or margin-anchored table that breaks across pages now moves the earlier lines it covers below its first part when they fit there. The table no longer moves to the next page in that case.
