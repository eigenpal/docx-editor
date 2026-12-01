---
'@docx-editor.dev/core': minor
---

In the Paragraph dialog, First line and Hanging start at 0.5 in (1.27 cm), and OK returns focus to the document. A new `measurementUnit` option shows dialog and ruler lengths in inches or centimeters from the locale by default, `measurementUnit="inch"` keeps inches, and the `dialogs.pageSetup.pageSizes.*` and `dialogs.paragraph.unitInches` catalog keys are deprecated.
