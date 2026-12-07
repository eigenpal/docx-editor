---
'@docx-editor.dev/pro': patch
---

Document compare refuses fewer document pairs. It now handles section breaks that only one document has, with their headers and footers, range markers between table rows or cells, and page borders or section note settings that only the revised document adds. Fixes #2702
