---
'@docx-editor.dev/core': patch
---

The editor logs one console warning in the browser when a document's text uses fonts that have no font file, and links to the recommended font setup. It also reports a `font.failed` diagnostic with the `font.missing` code for such a document, also when no font source is configured, and a host that listens for diagnostics gets no console warning.
