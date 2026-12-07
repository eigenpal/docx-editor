---
'@docx-editor.dev/pro': patch
---

Document compare no longer shows text in a mix of both documents' default fonts, sizes, and spacing when their document defaults differ. The result keeps the original defaults and records the revised look in the default paragraph style as tracked formatting changes, so Accept all shows the revised look and Reject all shows the original look. Fixes #2706
