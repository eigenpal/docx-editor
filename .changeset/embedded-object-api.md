---
'@docx-editor.dev/core': minor
---

Embedded objects (`w:object`) can be listed, read, selected, and replaced through the `embeddedObjects` and `embeddedObject` queries and the `replaceEmbeddedObject` command, and suggesting mode records picture and object replacements as tracked changes. Picture inserts work before VML shapes and objects, and `canExecuteImageCommand` predicts each insert refusal with a stable reason. Image commands now refuse locked content with `locked`, data-bound content with `bound`, and a stale target or package revision with `notFound`, where some reported `invalidArgs` before. Fixes #2249
