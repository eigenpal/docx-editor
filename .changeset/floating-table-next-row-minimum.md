---
'@docx-editor.dev/core': patch
---

Page- and margin-anchored tables that break across pages no longer count lines of a next row whose minimum height does not fit, or that cannot split. In compatibility mode 15, bottom alignment to the margin still counts the lines of a row that cannot split. In older compatibility modes, such a table now stays on its page when the lines it covers fit below its first part.
