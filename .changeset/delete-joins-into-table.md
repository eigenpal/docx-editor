---
'@docx-editor.dev/core': minor
---

Delete at the end of a paragraph that a table follows now joins the paragraph's text into the table's first cell, and removes an empty paragraph. A section break on that paragraph goes with it. When the paragraph sits between two tables, the two tables become one table that keeps the columns of both, unless they use different table styles. Fixes #2425.
