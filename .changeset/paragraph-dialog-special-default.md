---
'@docx-editor.dev/core': minor
---

A `measurementUnit` prop shows dialog and ruler lengths in inches or centimeters, by default from `locale` or the catalog language, so hosts with a non-US locale or catalog now see centimeters unless they set `measurementUnit="inch"`. The Paragraph dialog starts a First line or Hanging indent at 0.5 in, cleared dialog fields no longer write 0, OK in the Paragraph and Page Setup dialogs returns focus to the document, and the `dialogs.pageSetup.pageSizes.*` and `dialogs.paragraph.unitInches` catalog keys are deprecated in favor of `dialogs.pageSetup.pageSizeNames.*`, `dialogs.pageSetup.pageSizeOption`, and `units.inch`.
