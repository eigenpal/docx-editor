---
'@docx-editor.dev/pro': patch
---

Text that one person types in a paragraph stays when another person joins that paragraph to the one before it. This includes text typed next to a tab, break, picture, field, link, content control, or deleted letter in a paragraph that also has other text, and in an empty paragraph. An undo of a join beside a picture no longer stops the session. A letter typed after an undone join and a split stays in its paragraph. A tab or picture that is deleted after two people joined its paragraph at the same time stays deleted. Fixes #3362, #3383, #3387, #3392, #3403, and #3405.
