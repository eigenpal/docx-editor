---
'@docx-editor.dev/editor-api': patch
---

The core and editor-api bundles break minified code into short lines, so an uncaught error in Node prints one short source line instead of the whole bundle.
