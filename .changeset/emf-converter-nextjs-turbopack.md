---
'@docx-editor.dev/core': patch
'@docx-editor.dev/pro': patch
---

Next.js apps that render the editor build again with Turbopack, the default bundler since Next.js 16. In 2.42.0, `next build` failed with `Module not found: Can't resolve '@napi-rs/canvas'`, or with `non-ecmascript placeable asset` when that package was installed. Update `emf-converter` to 5.0.4, whose Node build marks its optional `@napi-rs/canvas` import so that bundlers leave it alone. Fixes the build without a change to `next.config`.
