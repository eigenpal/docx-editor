---
'@docx-editor.dev/core': patch
---

Update `emf-converter` to 5.0.9, `fflate` to 0.8.4, and the ProseMirror, Vue, and Hocuspocus dependencies to their latest patch and minor releases. A package whose ZIP headers declare sizes that deflate cannot produce now fails to open with `inflate-error` instead of `too-large`.
