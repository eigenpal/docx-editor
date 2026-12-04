---
'@docx-editor.dev/core': minor
---

The context menu "Copy formatting" row now arms the format painter for one application, so the next selection receives the formatting, and Escape disarms it. The `copyFormatting` command accepts `arm: true` for the same behavior; without it, the command and the keyboard shortcut only copy. Fixes #2318
