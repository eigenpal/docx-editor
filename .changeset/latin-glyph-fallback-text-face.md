---
'@docx-editor.dev/core': patch
---

A Latin letter, digit, or punctuation mark that a run's font lacks now draws in the text fallback face (Times New Roman or its substitute), in layout and in paint. It drew in Noto Sans Symbols 2, whose digits are 1.1 em wide, so `1.2` in a heading whose embedded font is a subset without digits showed as `1 . 2`. Symbols, mathematical operators, and joining scripts keep their fallback order.
