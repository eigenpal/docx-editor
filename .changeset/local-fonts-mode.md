---
'@docx-editor.dev/core': minor
---

Add the `localFonts` option to `createDocxEditor`, the React `localFonts` prop, and the Vue `local-fonts` prop. Set it to `'off'` to render a family that no font source or substitute serves in its fallback face instead of a font installed on the computer, so line breaks do not depend on the computer.
