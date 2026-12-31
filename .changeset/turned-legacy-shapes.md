---
'@docx-editor.dev/core': patch
---

Show rotated legacy VML shapes, groups, and pictures that sit in line with text, and give their line the room that the rotated object takes. Rotated legacy text boxes take that room too, a negative bottom `wp:effectExtent` no longer makes a line too high, and a shape that a negative top one raises keeps its top on the first line of a page. Fixes #3316.
