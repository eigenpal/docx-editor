---
'@docx-editor.dev/core': patch
'@docx-editor.dev/react': patch
'@docx-editor.dev/vue': patch
---

A crop now sizes the picture to the part that stays visible, so the picture no longer stretches. A floating picture keeps the visible part in place, and removing the crop restores the size. The line height around a turned picture now follows its new size. The natural size of a cropped picture is the size of its visible part. In `setImageProperties`, size and position fields in the same command replace the values that the crop gives.
