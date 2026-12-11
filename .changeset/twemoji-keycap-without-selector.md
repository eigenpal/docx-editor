---
'@docx-editor.dev/fonts': patch
---

Emoji sequences with U+FE0F, such as the keycap 1️⃣ and the ZWJ sequence 🏳️‍🌈, draw as one color emoji in Chrome. Before, a keycap drew blank and a ZWJ sequence drew as its separate parts. The packaged Twemoji Mozilla adds each such ligature without U+FE0F, and its artwork is unchanged.
