---
'@docx-editor.dev/core': patch
---

Vertically merged cells now continue across a page break beside their rows in nested tables and in two-row merges, and a last row with an exact height clips their text. A nested table no longer disappears when its outer cell merges down from a row with an exact height, its rows keep their height after a page break when the tables use cell spacing, and a row with an exact height that nearly fills the page no longer stops layout. Fixes #3297
