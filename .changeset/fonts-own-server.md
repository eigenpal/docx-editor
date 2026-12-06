---
'@docx-editor.dev/fonts': minor
---

`googleFonts({ source })` loads the pinned Google Fonts catalog from your own server instead of the public CDN, and checks the SHA-256 digest of each file. The `docx-editor-fonts mirror` command, `mirrorFonts()`, and `createFontHandler()` from `@docx-editor.dev/fonts/server` download, verify, and serve the catalog. Fixes #2592
