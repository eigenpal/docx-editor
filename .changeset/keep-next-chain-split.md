---
'@docx-editor.dev/core': patch
---

Keep-with-next chains of three or more paragraphs break where the document expects. In compatibility mode 15, the nearest paragraph that can split keeps its first lines on the page and moves only its last lines, including in a chain that starts at the top of a page or column. In a section with one column, a chain that is taller than a page starts on the next page instead of staying after the content above it.
