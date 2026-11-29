---
'@docx-editor.dev/core': patch
---

In documents that declare a compatibility mode below 15, or none, every footnote area keeps the height of the continuation notice below its notes, so footnotes and the last body lines land on the right page. A continuation notice that the footnote list in `settings.xml` does not name, or whose paragraphs are empty with hidden paragraph marks, takes no room and does not appear.
