---
'@docx-editor.dev/core': minor
---

Documents with many sections, each with its own headers and footers, now open: a package can hold up to 10,000 XML parts and 50,000 relationships by default. A new `limits` option on `createDocxEditor`, and a `limits` prop on the React and Vue editors, sets the package budgets for the documents the editor opens, and a `replaceDocument` or refresh refusal over a budget reports the same `openFailure` code as a load. Fixes #2577
