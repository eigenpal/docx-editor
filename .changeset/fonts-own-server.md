---
'@docx-editor.dev/fonts': minor
---

`googleFonts({ source })` loads the pinned catalog from your own server instead of the public CDN, and `googleFontFiles()` lists each file with a content-addressed key. The resolver checks each file's SHA-256 digest before it caches the bytes, and a failure reports the code `loadFailed` or `hashMismatch`. The `docx-editor-fonts mirror` command and `mirrorFonts()` from `@docx-editor.dev/fonts/server/node` download the verified catalog into a directory, and `createFontHandler()` from `@docx-editor.dev/fonts/server` serves it from a Web-standard request handler, with optional CORS for a font server on another origin. Fixes #2592
