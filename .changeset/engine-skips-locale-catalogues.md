---
'@docx-editor.dev/core': patch
---

The editor engine no longer bundles every translation catalogue, so an app that uses English downloads about 1 MB less JavaScript before the editor opens. A `locale` setting still gives the translated table of contents title.
