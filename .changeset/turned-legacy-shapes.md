---
'@docx-editor.dev/core': patch
---

Show rotated legacy VML shapes, groups, and pictures that sit in line with text, and give their line the room that the rotated object takes. Rotated legacy text boxes take that room too, and a drawing with a negative bottom `wp:effectExtent` no longer makes its line too high. Fixes #3316.
