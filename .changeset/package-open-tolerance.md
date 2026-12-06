---
'@docx-editor.dev/core': minor
---

A document opens when one of its custom XML data or file properties parts cannot be read: the part keeps its bytes, saves back unchanged, and the `document.open` diagnostic lists its role in `unreadParts`. A relationship target now finds its part when the two names differ only in letter case, and a package whose main part is not a WordprocessingML document is refused with `open.missing-main-document` instead of opening as an empty page. Fixes #2575
