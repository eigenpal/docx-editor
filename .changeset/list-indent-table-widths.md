---
'@docx-editor.dev/core': patch
---

Changing the indent of a list level, for example with `List.setLevelIndents()`, now updates the column widths of AutoFit tables that contain the list. Previously, a table could keep its old widths until its next edit.
