---
'@docx-editor.dev/core': patch
---

Do not call `preventDefault()` on composition `beforeinput` events so WebKit (macOS Safari / WKWebView) `insertFromComposition` commits are not dropped.
