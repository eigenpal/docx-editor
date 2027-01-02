---
'@docx-editor.dev/core': patch
---

Direct typing no longer removes a pending suggestion in a content control whose placeholder has no placeholder style, in nested content controls, or in a locked content control. When you reject the suggestion, the placeholder is a placeholder again, so the next text that you type replaces it. Fixes #3477. Fixes #3478
