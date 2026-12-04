---
'@docx-editor.dev/core': minor
---

Delete a section break with Delete in front of it or from the context menu, and change a break between next page and continuous; the joined content takes the next section's page setup and headers. Backspace after a break keeps it, the `snapshot().sectionBreak` field reports the break at the selection, and the editor API reads and writes `PageSetup.sectionStart`. Fixes #2319
