---
'@docx-editor.dev/vue': patch
---

The adapter loads on Vue 3.3 and 3.4 and uses Vue 3.3 component types for strict `bundler` checks. Keep component creation order consistent during hydration and set a distinct `app.config.idPrefix` per Vue 3.5 app.
