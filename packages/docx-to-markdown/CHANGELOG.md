# @docx-editor.dev/docx-to-markdown

## 2.48.0

### Patch Changes

- 3be8b00: Reduce the size of the `docx-to-markdown` Python wheels so that PyPI accepts the Linux builds.
- Updated dependencies: @docx-editor.dev/core@2.48.0, @docx-editor.dev/fonts@2.48.0

## 2.47.0

### Patch Changes

- bd1979e: Markdown export turns plain HTTP and HTTPS addresses with consistent formatting into links. Markdown escapes no longer change their destinations.
- 41b440f: The Markdown example preserves literal backslashes when you preview part of a web address in a review.
- Updated dependencies: @docx-editor.dev/core@2.47.0, @docx-editor.dev/fonts@2.47.0

## 2.46.0

### Patch Changes

- 6d1d63c: For Markdown conversion in Next.js, add `@docx-editor.dev/docx-to-markdown` to `serverExternalPackages`. Leave `@docx-editor.dev/core` out so Turbopack can bundle the editor stylesheet without warnings.
- Updated dependencies: @docx-editor.dev/core@2.46.0, @docx-editor.dev/fonts@2.46.0

## 2.45.1

### Patch Changes

- Updated dependencies: @docx-editor.dev/fonts@2.45.1

## 2.45.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.45.0, @docx-editor.dev/fonts@2.45.0

## 2.44.0

### Minor Changes

- 32096e4: Use `describeDocumentRejection` to explain why a package failed to open. PDF export, Markdown export, and document comparison identify the limit that stopped processing. Fixes #2692 and #2695

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.44.0, @docx-editor.dev/fonts@2.44.0

## 2.43.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.43.0, @docx-editor.dev/fonts@2.43.0

## 2.42.1

### Patch Changes

- Updated dependencies: @docx-editor.dev/fonts@2.42.1

## 2.42.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.42.0, @docx-editor.dev/fonts@2.42.0

## 2.41.1

### Patch Changes

- Updated dependencies: @docx-editor.dev/fonts@2.41.1

## 2.41.0

### Patch Changes

- 59794d2: `exportMarkdown` now releases the document it converted before it returns. Before, consecutive exports of in-memory files kept each earlier document in memory until the calling task ended, about 200 MB per 500-page document.
- Updated dependencies: @docx-editor.dev/core@2.41.0, @docx-editor.dev/fonts@2.41.0

## 2.40.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.40.0, @docx-editor.dev/fonts@2.40.0

## 2.39.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.39.0, @docx-editor.dev/fonts@2.39.0

## 2.38.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.38.0, @docx-editor.dev/fonts@2.38.0

## 2.37.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.37.0, @docx-editor.dev/fonts@2.37.0

## 2.36.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.36.0, @docx-editor.dev/fonts@2.36.0

## 2.35.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.35.0, @docx-editor.dev/fonts@2.35.0

## 2.34.0

### Patch Changes

- 620b7ca: Markdown conversion and PDF export build against the latest layout records again.
- Updated dependencies: @docx-editor.dev/core@2.34.0, @docx-editor.dev/fonts@2.34.0

## 2.33.0

### Patch Changes

- 86b3e88: Markdown export now exports a chart's saved fallback picture from any session, also when the chart is drawn, and a chart that exports no image gets a warning that says why.
- Updated dependencies: @docx-editor.dev/core@2.33.0, @docx-editor.dev/fonts@2.33.0

## 2.32.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.32.0, @docx-editor.dev/fonts@2.32.0

## 2.31.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.31.0, @docx-editor.dev/fonts@2.31.0

## 2.30.0

### Minor Changes

- f09b44b: Add the `fontShaping` option, which sets the largest font file that text shaping accepts, separately from font loading limits.

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.30.0, @docx-editor.dev/fonts@2.30.0

## 2.29.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.29.0, @docx-editor.dev/fonts@2.29.0

## 2.28.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.28.0, @docx-editor.dev/fonts@2.28.0

## 2.27.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.27.0, @docx-editor.dev/fonts@2.27.0

## 2.26.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.26.0, @docx-editor.dev/fonts@2.26.0

## 2.25.0

### Patch Changes

- Updated dependencies [5d02def]
- Updated dependencies [95fbca3]
- Updated dependencies [e151687]
- Updated dependencies [5d02def]
- Updated dependencies [5d02def]
- Updated dependencies [95fbca3]
- Updated dependencies [7ac4f41]
- Updated dependencies [f098ae6]
- Updated dependencies [a13f6a7]
- Updated dependencies [5d02def]
  - @docx-editor.dev/core@2.25.0
  - @docx-editor.dev/fonts@2.25.0

## 2.24.0

### Patch Changes

- Updated dependencies [3a8853f]
- Updated dependencies [de3aac8]
- Updated dependencies [79d8bc1]
- Updated dependencies [997814e]
- Updated dependencies [de3aac8]
  - @docx-editor.dev/core@2.24.0
  - @docx-editor.dev/fonts@2.24.0

## 2.23.0

### Patch Changes

- Updated dependencies [30bd2a8]
- Updated dependencies [e608e2d]
- Updated dependencies [e608e2d]
- Updated dependencies [30bd2a8]
- Updated dependencies [b981ea6]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [0e42c85]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [d04902a]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [e608e2d]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [a2951cf]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [ab460dc]
- Updated dependencies [30bd2a8]
- Updated dependencies [e633def]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [cee5764]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [390c177]
- Updated dependencies [30bd2a8]
- Updated dependencies [ae1afe0]
- Updated dependencies [30bd2a8]
- Updated dependencies [bf776f2]
- Updated dependencies [30bd2a8]
- Updated dependencies [d6c75d2]
- Updated dependencies [2eea4de]
- Updated dependencies [30bd2a8]
- Updated dependencies [e040ff8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [aab4053]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [e608e2d]
- Updated dependencies [e608e2d]
- Updated dependencies [e608e2d]
- Updated dependencies [30bd2a8]
- Updated dependencies [9afb832]
- Updated dependencies [6794f4d]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
- Updated dependencies [30bd2a8]
  - @docx-editor.dev/core@2.23.0
  - @docx-editor.dev/fonts@2.23.0

## 2.22.0

### Patch Changes

- Updated dependencies [139688b]
- Updated dependencies [d98b6d8]
- Updated dependencies [abc656b]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [9912e81]
- Updated dependencies [7ff2004]
- Updated dependencies [fe66ece]
- Updated dependencies [ac84ccf]
- Updated dependencies [cde01d8]
- Updated dependencies [648f13c]
- Updated dependencies [95c792f]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [d98b6d8]
- Updated dependencies [23093e9]
- Updated dependencies [edfb06d]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [d98b6d8]
- Updated dependencies [07718bd]
- Updated dependencies [d98b6d8]
- Updated dependencies [e6616fe]
- Updated dependencies [1bb2434]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [139688b]
- Updated dependencies [a893c05]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [9db7eb3]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
- Updated dependencies [07718bd]
  - @docx-editor.dev/core@2.22.0
  - @docx-editor.dev/fonts@2.22.0

## 2.21.1

### Patch Changes

- @docx-editor.dev/fonts@2.21.1

## 2.21.0

### Minor Changes

- 45a1709: Add the `docx-to-markdown` Python package and CLI for Python 3.11+, with a bundled runtime and packaged fonts. Platform wheels support Linux and macOS on x64 and ARM64, and Windows on x64, without a separate Node.js or Bun installation.

### Patch Changes

- Updated dependencies [ab9548d]
- Updated dependencies [db1b50c]
- Updated dependencies [424a121]
- Updated dependencies [be94e1c]
- Updated dependencies [f30cd6a]
- Updated dependencies [424a121]
- Updated dependencies [87b8b3d]
- Updated dependencies [06b79d7]
- Updated dependencies [06b79d7]
- Updated dependencies [40ef065]
- Updated dependencies [14a3468]
- Updated dependencies [424a121]
- Updated dependencies [2d4e0e7]
  - @docx-editor.dev/core@2.21.0
  - @docx-editor.dev/fonts@2.21.0

## 2.20.0

### Patch Changes

- Updated dependencies [a9034d4]
- Updated dependencies [c10916a]
- Updated dependencies [a9034d4]
- Updated dependencies [a9034d4]
- Updated dependencies [a9034d4]
- Updated dependencies [a9034d4]
- Updated dependencies [a9034d4]
  - @docx-editor.dev/core@2.20.0
  - @docx-editor.dev/fonts@2.20.0

## 2.19.1

### Patch Changes

- @docx-editor.dev/fonts@2.19.1

## 2.19.0

### Minor Changes

- 4e8e21d: Add the public `@docx-editor.dev/docx-to-markdown` package for converting DOCX files to Markdown with page output, images, comments, and tracked changes. Include installation, image delivery, and integration guides, with the documentation under Export formats.

### Patch Changes

- @docx-editor.dev/core@2.19.0
  - @docx-editor.dev/fonts@2.19.0
