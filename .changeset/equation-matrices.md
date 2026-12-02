---
'@docx-editor.dev/core': minor
---

Equations draw matrices (`m:m`), and equations of up to 2,048 OMML nodes draw instead of falling back at 256; you can edit a matrix in the equation popover as `■(a&b@c&d)`, or through a typed `matrix` expression in `applyEquation` and `setMathEquation`. `EquationExpression` gains the `matrix` kind, `EquationAction` the `replaceExpression` action, and `EquationCanResult` the `invalid` code, so exhaustive switches over them need new cases. Fixes #2248
