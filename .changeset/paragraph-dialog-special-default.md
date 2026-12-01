---
'@docx-editor.dev/core': minor
---

In the Paragraph dialog, choosing First line or Hanging starts the indent at 0.5 in (1.27 cm) instead of 0, and switching between them keeps the length. The `measurementUnit` prop (`'inch'` or `'cm'`) sets the unit for lengths in the Paragraph, Page Setup, and header and footer dialogs and in the rulers. It defaults from `locale`, else from the `i18n` catalog language: inches for `en-US` and centimeters for most others, so hosts that pass a non-US `locale` such as `en-GB` or `de-DE`, or a non-English catalog, now see centimeters unless they set `measurementUnit="inch"`. Custom catalogs must move `dialogs.pageSetup.pageSizes.*` to `dialogs.pageSetup.pageSizeNames.*` (names only; `dialogs.pageSetup.pageSizeOption` adds the sizes) and `dialogs.paragraph.unitInches` to `units.inch`.
