---
'@docx-editor.dev/react': patch
---

The React editor no longer reports “Maximum update depth exceeded” during repeated navigation, deletion, image adjustments, or review actions. React and Vue keep your reply when navigation returns to the same change or another reviewer resolves it. Fixes #2869
