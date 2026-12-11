---
'@docx-editor.dev/fonts': patch
---

Keycap emoji such as 1️⃣, #️⃣, and *️⃣ draw in Twemoji Mozilla in Chrome. The release forms a keycap only from a ligature that includes U+FE0F, and in Chrome that ligature did not form, so the keycap drew as two empty glyphs. The packaged Twemoji Mozilla adds the same ligatures without U+FE0F. The artwork is unchanged.
