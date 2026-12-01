---
'@docx-editor.dev/core': minor
---

The Paragraph dialog starts a First line or Hanging indent at 0.5 in, and a new `measurementUnit` prop shows dialog and ruler lengths in inches or centimeters, by default from `locale` or the catalog language, so most non-US locales now see centimeters. The `dialogs.pageSetup.pageSizes.*` and `dialogs.paragraph.unitInches` catalog keys are deprecated in favor of `dialogs.pageSetup.pageSizeNames.*`, `dialogs.pageSetup.pageSizeOption`, and `units.inch`.
