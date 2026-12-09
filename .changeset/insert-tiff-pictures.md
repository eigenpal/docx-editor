---
'@docx-editor.dev/react': minor
---

The insert-image action, drag and drop, and pasted image files now accept TIFF pictures and store them as PNG, using the first page and keeping the TIFF resolution. The new `prepareImageBytes` function in the React and Vue adapters runs the same conversion for custom insert flows, and TIFF decoding now stays within the image resource limits for sample layout and compressed data. Fixes #2791
