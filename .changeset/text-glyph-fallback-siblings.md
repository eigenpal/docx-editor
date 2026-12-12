---
'@docx-editor.dev/core': patch
---

Extend text-face-first glyph fallback beyond Basic Latin and Latin-1 to cover Latin Extended, spacing modifiers, combining diacritical marks, Greek and Cyrillic prose letters, typographic spaces, curly quotes, dashes, ellipsis, Euro, and plain trademark. Previously, Noto Sans Symbols 2 and Noto Sans Math intercepted these characters when a run's font lacked them, producing sans-serif letters, straight-tick quotes, and detached combining accents. Symbols, mathematical operators, Greek math variants, and joining scripts keep their fallback order.
