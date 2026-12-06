---
'@docx-editor.dev/core': patch
---

The editor logs one console warning when a document's text uses fonts that have no font file, and links to the recommended font setup. It also reports this as a `font.missing` diagnostic, and a host that listens for diagnostics gets no console warning.
