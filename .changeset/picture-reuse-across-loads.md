---
'@docx-editor.dev/core': patch
---

Loading the same document again, as a host does after each server update, shows its pictures at once instead of a loading placeholder. The editor keeps decoded pictures for its lifetime, keyed by their content, and reuses their image URLs across loads. Fixes #2324
