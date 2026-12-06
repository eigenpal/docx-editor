---
'@docx-editor.dev/fonts': minor
---

`googleFonts({ source })` loads the pinned catalog from your own server instead of the public CDN, and `googleFontFiles()` lists each file with a content-addressed key. The resolver checks each file's SHA-256 digest before it caches the bytes, and a failure reports the code `loadFailed` or `hashMismatch`.
