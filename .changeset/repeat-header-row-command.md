---
'@docx-editor.dev/core': minor
'@docx-editor.dev/react': minor
'@docx-editor.dev/vue': minor
---

Add a "Repeat as header row" command to the table context menu. It turns the selected top rows into header rows that repeat on each page, or turns them back into body rows. The `toggleHeaderRow` editor command and the `table.headerRow` chrome slot provide the same action. Fixes #2626
