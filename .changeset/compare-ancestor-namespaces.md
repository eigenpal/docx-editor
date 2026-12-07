---
'@docx-editor.dev/pro': patch
---

`compareDocuments` compares documents whose `mc:Ignorable`, `xsi:type`, or `Requires` values name a namespace prefix declared on an element below the part root, and a read error during a compare returns a typed refusal instead of throwing. Fixes #2693
