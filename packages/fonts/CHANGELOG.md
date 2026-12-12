# @docx-editor.dev/fonts

## 2.45.0

### Minor Changes

- 3d8f945: `customFonts()` and `googleFonts()` accept `substitute` entries of the form `{ family, match }` that draw a document font in another face, and `googleFonts()` accepts `null` to stop loading a built-in substitute. The editor's font notice, PDF conversion, and Markdown conversion now report the same families with the same text, and Markdown conversion adds the `font-substitution` warning code. The PDF and Markdown converters export `customFonts` and `createPackagedFileFetch`. PDF conversion defaults to `fidelityPolicy: 'best-effort'` and returns diagnostics; pass `fidelityPolicy: 'strict'` to refuse unsupported content. Strict PDF conversion refuses a text face of other widths, such as Liberation Serif for Georgia, reports the CJK, mathematics, symbol, Arabic, and emoji fallback faces as information, and accepts a font source substitution without `match`.
- f1a1825: The editor, the font packages, and PDF export read font substitutes from one table, exported as `FONT_SUBSTITUTIONS` from `@docx-editor.dev/core/layout`. `googleFonts()` adds metric-compatible substitutes for Arial and Helvetica (Arimo) and Georgia (Gelasio), close substitutes for Consolas, Lucida Console, Calibri Light, Corbel, and Constantia, and the font notice reports a family drawn in a face of only similar widths.

### Patch Changes

- 55f9098: Emoji sequences with U+FE0F, such as the keycap 1️⃣ and the ZWJ sequence 🏳️‍🌈, draw as one color emoji in Chrome. Before, a keycap drew blank and a ZWJ sequence drew as its separate parts. The packaged Twemoji Mozilla adds each such ligature without U+FE0F, and its artwork is unchanged.
- 496e8d5: Draw an emoji ZWJ sequence that omits one of its two U+FE0F selectors, such as eye in speech bubble or transgender flag, as one color emoji in Safari.

## 2.44.0

### Minor Changes

- 2edc500: `googleFonts({ source })` loads the pinned Google Fonts catalog from your own server instead of the public CDN, and checks the SHA-256 digest of each file. The `docx-editor-fonts mirror` command, `mirrorFonts()`, and `createFontHandler()` from `@docx-editor.dev/fonts/server` download, verify, and serve the catalog. Fixes #2592

### Patch Changes

- e55fe43: Text set in Cambria now wraps and paginates with Cambria's advance widths and line height. The package ships Caladea 1.002 under the Apache License 2.0, and `googleFonts()` serves Cambria from it instead of the Google Fonts Caladea. Fixes #2741

## 2.43.0

No changes in this release.

## 2.42.1

No changes in this release.

## 2.42.0

No changes in this release.

## 2.41.1

No changes in this release.

## 2.41.0

No changes in this release.

## 2.40.0

No changes in this release.

## 2.39.0

No changes in this release.

## 2.38.0

No changes in this release.

## 2.37.0

No changes in this release.

## 2.36.0

No changes in this release.

## 2.35.0

## 2.34.0

## 2.33.0

### Minor Changes

- 469350a: `googleFonts()` serves Roboto and Open Sans from pinned static faces, so the font picker lists them on every computer when you use it.

## 2.32.0

## 2.31.0

## 2.30.0

## 2.29.0

## 2.28.0

## 2.27.0

## 2.26.0

## 2.25.0

## 2.24.0

## 2.23.0

## 2.22.0

## 2.21.1

## 2.21.0

### Patch Changes

- 424a121: Read the `DOCX_EDITOR_FONT_ASSET_ROOT` environment variable in Node to relocate the packaged font directory, so single-file bundles can ship the fonts beside the executable. `packagedFonts()` now reports its Word-to-substitute mapping for a family an earlier origin covers under the substitute's own name, so registering Carlito yourself no longer leaves Calibri unresolved.

## 2.20.0

## 2.19.1

## 2.19.0

## 2.18.0

### Minor Changes

- 040e653: Improve Word fidelity for theme fonts, RTL numbers, floating-table passages, and narrow CJK punctuation.

  Use editor-scoped fonts; `packagedFonts.install` and `installDefaultFontFaces()` are deprecated and inert, so configure app fonts separately.

## 2.17.0

## 2.16.2

## 2.16.1

## 2.16.0

### Patch Changes

- d5cfeee: Stop `FONT_ASSET_ROOT` from throwing at module scope under webpack and Turbopack, which took down the whole client bundle of any app that imported this package.

  Those bundlers replace `new URL('../assets/<face>', import.meta.url)` with a bare relative path string for the asset they emitted. Deriving the asset root from one entry with a single-argument `new URL()` therefore threw `URL constructor: /_next/static/media/Caladea-Bold.<hash>.ttf is not a valid URL` while the module was still evaluating, where nothing can catch it.

  In a bundled build the root now reports a non-`file:` URL, which is what consumers already gate on before using it as a `createPackagedFileFetch` trusted root. That holds even when the page itself was opened from disk, as in an Electron renderer or a static export: the bundler moved the faces, so no local directory holds them, and a bundle serving assets from the path root would otherwise have resolved to the filesystem root, which `createPackagedFileFetch` rejects by throwing.

  Two ways a packaged face could silently fail to register are also fixed. The `FontFace` URL source read `.href` off the bundler's string, which is `undefined`, emitting the literal `url(undefined)`. And the source was unquoted, so an install path containing characters an unquoted CSS `url()` token forbids, parentheses among them, produced a token the browser could not parse.

## 2.15.1

### Patch changes

- 1acd366: Fix import crashes in webpack and Turbopack builds. Bundled `FONT_ASSET_ROOT` now returns a non-`file:` URL, including in Electron and pages opened from disk. Fix font loading when bundlers emit relative paths or install paths contain parentheses.

## 2.15.0

### Minor changes

- 0d81033: Export `FONT_ASSET_ROOT` to restrict font reads to the package directory.

### Patch changes

- 5284df5: Fix packaged font URLs in Turbopack, Vite, and webpack builds. The CommonJS build continues to use local font files in Node.js.

## 2.14.1

### Patch Changes

- 65e146c: Preserve one literal asset URL per packaged font face in the ESM browser build so Next.js with Turbopack, Vite, and webpack resolve every requested filename instead of collapsing dynamic URLs to one font. Keep the CommonJS build resolving the same packaged files in Node.

## 2.14.0

## 2.13.0

### Minor Changes

- 0860dd2: Match Word's widths and per-weight line box for documents that name Century Gothic, served on demand from the bundle by `googleFonts()`; `loadDefaultFonts()` and `defaultFonts()` now default to `WORD_DOCUMENT_DEFAULT_FAMILIES`, so `ALL_WORD_DEFAULT_FAMILIES` becomes an explicit opt-in that loads four more faces than before. Fixes #507.
- 48cc3f7: Add `packagedFonts()`, which serves the bundled Word substitutes on demand so a document loads the families it names plus its default face, rather than every face of Word's five document defaults, and give `useFonts` and `useDocxSource` one uniform origin list where order is precedence. `defaultFonts()` keeps working unchanged.

### Patch Changes

- 41952f2: Register a packaged face from the bytes already loaded, so it costs no second request and an injected `fetcher` sees every byte read for it. A face that fails to load still registers by URL. Fixes #596.

## 2.12.0

## 2.11.0

## 2.10.0

## 2.9.2

## 2.9.1

## 2.9.0

## 2.8.0

## 2.7.0

## 2.6.1

## 2.6.0

## 2.5.0

## 2.4.1

## 2.4.0

## 2.3.1

## 2.3.0

## 2.2.1

## 2.2.0

## 2.1.3

## 2.1.2

## 2.1.1

## 2.1.0

## 2.0.1

## 2.0.0
