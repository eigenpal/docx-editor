---
'@docx-editor.dev/core': minor
---

Equations draw matrices (`m:m`) with aligned rows and columns, and equations of up to 2,048 OMML nodes draw instead of falling back at 256. You can change a matrix through the new `matrix` expression in `applyEquation` and `setMathEquation`, or in the equation popover as `■(a&b@c&d)`, and saving keeps the `m:m` markup. Fixes #2248
