---
'@docx-editor.dev/docx-to-pdf': patch
---

PDF export releases the drawing commands of each finished page during the export, not at the end. Pages with drawings and documents with comment balloons keep their joined text until those parts are painted.
