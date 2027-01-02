---
'@docx-editor.dev/core': patch
---

Replacing the last content of a control that is removed on edit no longer replaces the placeholder in the next content control. Tabs and breaks also stay outside that next control. Fixes #3469
