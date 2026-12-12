---
'@docx-editor.dev/core': minor
---

Data-bound plain text, checkbox, date, combo box, and dropdown content controls are now editable, and each edit writes the value back to the bound custom XML node, including XPath descendant steps such as `//field`. In content controls, Tab and Shift+Tab move between controls, Space toggles a checkbox, Alt+Down opens a list or calendar, Shift+Enter breaks a line in a plain text control, and the press after a value is emptied removes the control. Typing into one of several adjacent placeholder controls no longer clears the others.
