---
'@docx-editor.dev/core': patch
---

Paragraphs kept with the next paragraph break where the document expects: in compatibility mode 15 the nearest kept paragraph that can split moves only its last lines, and in a section with one column a kept group taller than a page starts on the next page. Kept groups in sections with columns, or after or beside floating content, keep their previous layout.
