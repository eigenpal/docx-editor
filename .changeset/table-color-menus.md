---
'@docx-editor.dev/react': patch
---

A click on Clear cell fill in the table toolbar removes the cell fill, so a cell in a styled table shows its style fill again. After a pick in the cell fill or border color menu, the caret stays in the cell, and each menu is as wide as its color grid. An inline `ColorPicker.Content` leaves outside dismissal to the popup that holds it. Fixes #2541 Fixes #2542
