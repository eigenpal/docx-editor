---
'@docx-editor.dev/core': patch
---

Image properties can now add, change, and remove the link of a picture that a document stores as alternate content. In a shared session, a changed or removed picture link reaches every participant, and links that two participants add at once keep their own addresses, and undoing one keeps other links to the same address. A saved file can keep an address that no link uses. Fixes #3309
