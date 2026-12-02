---
'@docx-editor.dev/core': patch
---

In paragraphs that break lines at any character, line-end spaces now take room: a space that does not fit starts the next line, aligned and distributed lines count or spread the spaces that end them, and field results divide at the margin like other text. Latin words in such paragraphs still divide at the margin, as the standard specifies. Fixes #2232
