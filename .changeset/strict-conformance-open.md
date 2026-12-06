---
'@docx-editor.dev/core': patch
---

Open Strict conformance DOCX documents, which were refused as not being DOCX files. The editor reads their identifiers, percentage values, and unit-suffixed measures, and saves them as Transitional documents. Fixes #2576
