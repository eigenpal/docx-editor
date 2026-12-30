---
'@docx-editor.dev/core': patch
---

Find, `findMatches`, and Replace all search the text that the review view shows. In No Markup and Simple Markup, and in an editor without the review module, they skip tracked deletions. In Original, they skip tracked insertions. Replace refuses a match with a tracked change inside that the view hides, and changes nothing.
