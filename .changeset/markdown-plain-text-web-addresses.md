---
'@docx-editor.dev/docx-to-markdown': patch
---

Markdown export writes an http or https address that is plain text in the document as a working autolink, such as `<https://example.com/a_b>`. Before, escaped characters made the link point to a wrong address.
