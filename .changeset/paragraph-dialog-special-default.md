---
'@docx-editor.dev/core': minor
---

In the Paragraph dialog, choosing First line or Hanging starts the indent at 0.5 in (1.27 cm) instead of 0, and switching between them keeps the length. The `measurementUnit` prop (`'inch'` or `'cm'`) sets the unit for lengths in the Paragraph, Page Setup, and header and footer dialogs and in the rulers, and follows the locale by default: inches for `en-US`, centimeters for most other locales.
