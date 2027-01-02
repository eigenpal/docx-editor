# @docx-editor.dev/docx-to-pdf

## 2.48.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.48.0, @docx-editor.dev/fonts-cjk@2.48.0, @docx-editor.dev/fonts@2.48.0, @docx-editor.dev/pro@2.48.0

## 2.47.0

### Patch Changes

- 84522b1: PDF export converts a repeated GIF once per image object. Different picture effects can require separate conversions.
- 8ce9f23: If the `signal` passed to `openDocumentForExport` aborts while `exportPdfFrom` still needs pictures, the export now throws `ExportResourceError` with the code `aborted`, or `disposed` if you dispose the session. It no longer returns a PDF without those pictures or reports them as unsupported.
- 8ce9f23: PDF export releases the drawing commands of each finished page during the export, not at the end. Pages with drawings and documents with comment balloons keep their joined text until those parts are painted.
- Updated dependencies: @docx-editor.dev/core@2.47.0, @docx-editor.dev/fonts-cjk@2.47.0, @docx-editor.dev/fonts@2.47.0, @docx-editor.dev/pro@2.47.0

## 2.46.0

### Patch Changes

- 6d1d63c: For [standalone Next.js deployments](https://www.docx-editor.dev/docs/2.x/export/pdf/integrations#deploy-with-nextjs), include the entire optional `@docx-editor.dev/fonts-cjk` package. Otherwise, PDF export can omit Chinese, Japanese, and Korean characters or fail in strict mode.
- 6d1d63c: CommonJS applications can load the PDF converter on Node.js 20.16 and 22.3 without an `ERR_REQUIRE_ESM` error.
- Updated dependencies: @docx-editor.dev/core@2.46.0, @docx-editor.dev/fonts-cjk@2.46.0, @docx-editor.dev/fonts@2.46.0, @docx-editor.dev/pro@2.46.0

## 2.45.1

### Patch Changes

- ff32ed9: Next.js builds with Turbopack succeed again when they import the converter. In 2.45.0, the worker pool named its worker file in a form that made Turbopack read the package's type declarations as code, so `next build` failed.
- Updated dependencies: @docx-editor.dev/fonts@2.45.1, @docx-editor.dev/pro@2.45.1

## 2.45.0

### Minor Changes

- e416bfa: Speed up PDF conversion of long documents with footnotes, tab leaders, mixed scripts, and palette or transparent PNG pictures. Add `createPdfExportPool`, `exportPdfBatch`, and `warmUpPdfExport` to convert documents in parallel on worker threads and to keep serverless instances warm.
- f163ceb: Call `installHyphenation()` from `@docx-editor.dev/pro/hyphenation` with your patterns to enable automatic hyphenation for PDF exports. For worker pools, call it in the options module.
- 27c6fc2: PDF export defaults to `fidelityPolicy: 'best-effort'` and returns diagnostics. Pass `fidelityPolicy: 'strict'` to keep rejecting unsupported or approximate output, including missing glyphs.
- 20a872f: Set `defaultLanguage` for a PDF export pool or an individual document to hyphenate text without a language. Pool options now reject explicit `null` values that direct export rejects.

### Patch Changes

- d5fe9e5: PDF exports keep paragraph indents relative to the rounded text margin in table cells and columns. Exporting justified text avoids repeated scans of long lines.
- d5fe9e5: PDF exports align text more precisely across adjacent table cells and paragraphs with extra spacing. Vertically centered text keeps its position on wrapped and minimum-height lines.
- d5fe9e5: Copying PDF text preserves short tabs and gaps beside tab leaders and after list markers. A symbol in its own cell stays separate from the label in the next cell.
- a1e442d: PDF and Markdown conversion warn about default font substitutions and report unavailable families. PDF conversion also reports font problems that can omit text.
- d5fe9e5: PDF exports round first-column text margins at half-twip borders without moving the borders.
- d5fe9e5: Keep body text together when you copy a page from an exported PDF. Floating tables and text frames follow the body text on each page.
- d5fe9e5: Position text in exported PDFs using the paragraph borders and the space between each border and the text.
- 602ec7d: Return completed PDFs and handle cancellation while a batch waits for the next document from an asynchronous source.
- 18e40e4: PDF text now extracts correctly with pdfminer.six, pdfplumber, and pypdf. Fixes #2853
- c54f7f2: PDF export preserves surrounding text when a font lacks a glyph. It also improves text extraction for color emoji and right-to-left words.
- af51e6d: PDF export draws each cell and paragraph border from the edge it shares with the shading it borders, so no strip of shading shows beside a thin border. Fixes #2802
- d5fe9e5: PDF text selection uses the line height of substitute fonts and the layout width of checkbox symbols.
- Updated dependencies: @docx-editor.dev/core@2.45.0, @docx-editor.dev/fonts-cjk@2.45.0, @docx-editor.dev/fonts@2.45.0, @docx-editor.dev/pro@2.45.0

## 2.44.0

### Minor Changes

- 32096e4: Use `describeDocumentRejection` to explain why a package failed to open. PDF export, Markdown export, and document comparison identify the limit that stopped processing. Fixes #2692 and #2695

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.44.0, @docx-editor.dev/fonts-cjk@2.44.0, @docx-editor.dev/fonts@2.44.0, @docx-editor.dev/pro@2.44.0

## 2.43.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.43.0, @docx-editor.dev/fonts-cjk@2.43.0, @docx-editor.dev/fonts@2.43.0, @docx-editor.dev/pro@2.43.0

## 2.42.1

### Patch Changes

- Updated dependencies: @docx-editor.dev/fonts@2.42.1, @docx-editor.dev/pro@2.42.1

## 2.42.0

### Patch Changes

- cf26397: PDF export places text baselines more accurately. Single-spaced lines, lines with a minimum or exact line height, and the first and last lines of paragraphs with space before or after no longer paint a fraction of a point too high or too low. Runs in different fonts on one line share one baseline.
- 58bc598: PDF export draws the letters, digits, and punctuation of fonts that also contain color emoji. They render in the run's color and stay selectable as text. Fixes #2188
- bdce49b: Emoji at the very start of a document stay searchable and selectable as text in exported PDFs.
- de4b99c: Text with an outline extracts from exported PDFs in reading order.
- c1555fa: PDF export keeps the text outline on the characters that follow an emoji in the same run.
- Updated dependencies: @docx-editor.dev/core@2.42.0, @docx-editor.dev/fonts-cjk@2.42.0, @docx-editor.dev/fonts@2.42.0, @docx-editor.dev/pro@2.42.0

## 2.41.1

### Patch Changes

- Updated dependencies: @docx-editor.dev/fonts@2.41.1, @docx-editor.dev/pro@2.41.1

## 2.41.0

### Patch Changes

- e1a91dd: A bold or italic face that stands in as a synthesized style of another face of its family again keeps the end-of-cell line height and East Asian punctuation fitting. A face that your font resolver substitutes for a family with its own faces now paints in that face. PDF export reports faces drawn from another face of their family as partial coverage, so strict font policy refuses them. An English family name such as `Meiryo` finds faces supplied under its localized name.
- bfd023e: A font family with faces under its own name, from your font resolver or embedded in the DOCX, now draws each face it lacks as a synthesized style of its nearest own face, in measurement, paint, and PDF export. Before, those faces measured in the class fallback while paint synthesized them.
- 285d381: A symbol character from a missing symbol font no longer makes its line taller in PDF export. The stand-in symbol face now uses a line box close to a text line, so the lines and pages below keep their positions.
- Updated dependencies: @docx-editor.dev/core@2.41.0, @docx-editor.dev/fonts-cjk@2.41.0, @docx-editor.dev/fonts@2.41.0, @docx-editor.dev/pro@2.41.0

## 2.40.0

### Patch Changes

- aa385fa: Fill the automatic space between East Asian text and Latin letters or digits with the highlight or shading of the text before it, on screen and in PDF export.
- Updated dependencies: @docx-editor.dev/core@2.40.0, @docx-editor.dev/fonts-cjk@2.40.0, @docx-editor.dev/fonts@2.40.0, @docx-editor.dev/pro@2.40.0

## 2.39.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.39.0, @docx-editor.dev/fonts-cjk@2.39.0, @docx-editor.dev/fonts@2.39.0, @docx-editor.dev/pro@2.39.0

## 2.38.0

### Patch Changes

- 92cc58b: Fix PDF export failures for empty shapes with effect extents.
- Updated dependencies: @docx-editor.dev/core@2.38.0, @docx-editor.dev/fonts-cjk@2.38.0, @docx-editor.dev/fonts@2.38.0, @docx-editor.dev/pro@2.38.0

## 2.37.0

### Patch Changes

- 7d619fe: Fix exported PDFs that printed some characters as empty boxes when the document used more than one font. The PDF `Producer` now names the converter version.
- Updated dependencies: @docx-editor.dev/core@2.37.0, @docx-editor.dev/fonts-cjk@2.37.0, @docx-editor.dev/fonts@2.37.0, @docx-editor.dev/pro@2.37.0

## 2.36.0

### Patch Changes

- 0966a72: Remove obsolete local PDF tool commands from the source checkout.
- Updated dependencies: @docx-editor.dev/core@2.36.0, @docx-editor.dev/fonts-cjk@2.36.0, @docx-editor.dev/fonts@2.36.0, @docx-editor.dev/pro@2.36.0

## 2.35.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.35.0, @docx-editor.dev/fonts-cjk@2.35.0, @docx-editor.dev/fonts@2.35.0, @docx-editor.dev/pro@2.35.0

## 2.34.0

### Minor Changes

- 55e7541: PDF export now shows tracked changes by default (`displayMode: 'all-markup'`) with changed-line bars, and a document with comments shrinks each page beside a markup pane that shows every comment as a balloon. Set `displayMode: 'proposed'` to keep the previous output.
- 9f098f2: PDF export reports a metafile picture that stops at a malformed record as `metafile-record`, and keeps `metafile-limit` for a picture that stops at a resource bound. The font notice no longer lists a face that only hidden text or a hidden symbol uses.

### Patch Changes

- 94d7d1c: A comment balloon in PDF export now stands on the page where its range ends, also when a split table row carries part of the range onto a later page.
- 5abd50f: A localized East Asian font name, such as メイリオ, now resolves to the face supplied under its English name, and a missing bold or italic face of an East Asian family draws in that family's regular face. Fixes #1647.
- afca693: PDF export parses merged equation text in linear time and no longer writes two adjustment numbers without a separator.
- 6505457: Equations with spaced operators paint each source run as one text span, and PDF export writes one text object per face and baseline, so pages with many operators paint faster and export smaller. Fixes #1560.
- 233aeaa: Text in Garamond keeps the font's own line height when the font is not available, so its line spacing and page breaks no longer depend on the fallback font. Fixes #563.
- 752d5fb: Kana compression keeps a kana and its spaced sound mark on a full line, and PDF text gives a kana and a joined sound mark as the precomposed character. Fixes #1638.
- 620b7ca: Markdown conversion and PDF export build against the latest layout records again.
- 45cd6f8: EMF and WMF pictures in PDF export take the picture's brightness and contrast, so a washed-out picture watermark exports faded, and a metafile that stops at a malformed record reports a diagnostic instead of exporting blank. With the default strict fidelity policy, grayscale or black-and-white metafile pictures and metafiles that stop early now reject the export; use `'best-effort'` to keep them. Fixes #1338.
- f7baed2: PDF export paints equations with an overline or underline bar and draws equation text in the same face that layout measured.
- 78abf89: PDF export draws highlight, shading, strikethrough, every underline style, and tracked-change marks continuously across the gaps of justified and distributed lines, as the editor does.
- 5abd50f: Symbols that the text fonts lack, such as ballot boxes, no longer make their line taller than the symbol fallback font does when a packaged font draws them. Fixes #1648.
- Updated dependencies: @docx-editor.dev/core@2.34.0, @docx-editor.dev/fonts-cjk@2.34.0, @docx-editor.dev/fonts@2.34.0, @docx-editor.dev/pro@2.34.0

## 2.33.0

### Minor Changes

- 2b4c7b8: Render authored diagonal cell borders in the editor and PDF export.

### Patch Changes

- 0c90746: PDF export keeps an Arabic word when a symbol beside it in the same run, such as a checkbox, is missing from its font.
- f85416f: GIF pictures and picture bullets now appear in PDF export, drawn from their first frame with transparency kept.
- Updated dependencies: @docx-editor.dev/core@2.33.0, @docx-editor.dev/fonts-cjk@2.33.0, @docx-editor.dev/fonts@2.33.0, @docx-editor.dev/pro@2.33.0

## 2.32.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.32.0, @docx-editor.dev/fonts-cjk@2.32.0, @docx-editor.dev/fonts@2.32.0

## 2.31.0

### Patch Changes

- 02b31d7: Long documents with justified text, footnotes, tables, and SimSun text now break lines and pages more accurately. PDF export now completes long documents and uses installed Garamond and large CJK fonts.
- 784b7d7: Preserve authored vector line caps and round or bevel joins in SVG and PDF output.
- Updated dependencies: @docx-editor.dev/core@2.31.0, @docx-editor.dev/fonts-cjk@2.31.0, @docx-editor.dev/fonts@2.31.0

## 2.30.0

### Minor Changes

- f09b44b: Add the `fontShaping` option, which sets the largest font file that text shaping accepts, separately from font loading limits.

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.30.0, @docx-editor.dev/fonts-cjk@2.30.0, @docx-editor.dev/fonts@2.30.0

## 2.29.0

### Patch Changes

- 3877653: Text copied or searched in exported PDFs now lines up with the painted words after tabs, hidden text, and list markers.
- Updated dependencies: @docx-editor.dev/core@2.29.0, @docx-editor.dev/fonts-cjk@2.29.0, @docx-editor.dev/fonts@2.29.0

## 2.28.0

### Patch Changes

- 9535470: With `revisionsIn: 'balloons'`, comments that reply to tracked changes no longer open an empty review pane, and the new `reviewPaneListsItem` export tells a custom review pane which items to list. PDF export marks text in tracked table rows inside text boxes.
- Updated dependencies: @docx-editor.dev/core@2.28.0, @docx-editor.dev/fonts-cjk@2.28.0, @docx-editor.dev/fonts@2.28.0

## 2.27.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.27.0, @docx-editor.dev/fonts-cjk@2.27.0, @docx-editor.dev/fonts@2.27.0

## 2.26.0

### Patch Changes

- Updated dependencies: @docx-editor.dev/core@2.26.0, @docx-editor.dev/fonts-cjk@2.26.0, @docx-editor.dev/fonts@2.26.0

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
  - @docx-editor.dev/fonts-cjk@2.25.0

## 2.24.0

### Patch Changes

- 79d8bc1: Reduce repeated font metric reads and number formatting during PDF export.
- 79d8bc1: Reduce the time needed to compare PDF page colors.
- Updated dependencies [3a8853f]
- Updated dependencies [de3aac8]
- Updated dependencies [79d8bc1]
- Updated dependencies [997814e]
- Updated dependencies [de3aac8]
  - @docx-editor.dev/core@2.24.0
  - @docx-editor.dev/fonts@2.24.0
  - @docx-editor.dev/fonts-cjk@2.24.0

## 2.23.0

### Minor Changes

- dbed488: The Noto Sans CJK JP fallback font moves to the optional `@docx-editor.dev/fonts-cjk` package, which reduces the PDF converter download by about 13 MB. Install `@docx-editor.dev/fonts-cjk` to keep CJK text rendering on hosts without CJK fonts.

### Patch Changes

- 30bd2a8: Add evaluation tools for page layout, source text locations, and cached page-word screening.
- e608e2d: PDF export now draws Hebrew text in a run whose font has no Hebrew glyphs in Times New Roman, or in Liberation Serif where Times New Roman is not installed, instead of dropping it.
- e608e2d: PDF export now refuses a font glyph whose composite parts nest too deeply or refer to themselves, instead of hanging or failing the whole export.
- e608e2d: PDF export no longer draws wrong glyph shapes when a large Arabic document fills the embedded font past its short offset limit.
- e608e2d: PDF export now draws synthetic bold and italic text when the font has no bold or italic face, such as bold Arabic in Noto Sans Arabic.
- e608e2d: Text copied or extracted from exported PDFs now reads Arabic, Persian, Urdu and Hebrew lines in logical order as whole words, in MuPDF, Poppler and pdf.js.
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
  - @docx-editor.dev/fonts-cjk@2.23.0

## 2.22.0

### Minor Changes

- 648f13c: Add DOCX to PDF conversion for Node.js under the EigenPal Pro License.

### Patch Changes

- ac84ccf: Convert long documents to PDF about twice as fast, and shape text faster in the editor and in headless exports. Page content is unchanged, but compressed PDF stream bytes can differ.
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
