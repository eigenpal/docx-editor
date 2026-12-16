<p align="center">
  <a href="https://www.docx-editor.dev/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/eigenpal/docx-editor/main/.github/assets/readme-logo-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/eigenpal/docx-editor/main/.github/assets/readme-logo-light.svg" />
      <img src="https://raw.githubusercontent.com/eigenpal/docx-editor/main/.github/assets/readme-logo-light.svg" alt="DOCX Editor by EigenPal" width="320" height="90" />
    </picture>
  </a>
</p>

# DOCX to PDF

`@docx-editor.dev/docx-to-pdf` converts DOCX documents to PDF on Node.js. It uses Core's pagination, font resolution, and positioned glyphs to produce searchable text.

The package uses the [EigenPal Pro License](LICENSE.md). Production use requires a commercial agreement.

## Before you begin

Use Node.js 20.16.0 or later in the 20.x release line, or Node.js 22.3.0 or later. The converter needs WebAssembly and its packaged font assets. Install a compatible `@docx-editor.dev/core` peer alongside the converter. Keep one Core copy in your application.

## Install the package

```sh
npm install @docx-editor.dev/docx-to-pdf @docx-editor.dev/core @docx-editor.dev/fonts
```

For Chinese, Japanese, or Korean text, supply suitable fonts or install the optional `@docx-editor.dev/fonts-cjk` package. The converter finds the package without configuration. Install it on Linux servers and containers: they usually have no CJK fonts, and that text is then missing from the PDF.

If you previously relied on bundled CJK coverage, add the optional package to your production dependencies. For installation and deployment details, see [Configure PDF fonts](docs/fonts.md).

## Set up fonts

PDF export searches the Node.js host for installed fonts by default. It then checks substitutes from `@docx-editor.dev/fonts`. A server cannot read fonts on a visitor's computer. Set `useSystemFonts: false` for consistent font selection across hosts.

For online conversion, we recommend `fallbackFonts: googleFonts()`. It requests missing faces after local sources and packaged substitutes. Requests can reveal font families to the CDN. For private documents, supply local fonts through `fonts`.

Check `result.fontResolution` for the fonts that the converter selected.

If a font problem can omit text, the converter logs an error for each affected PDF. Check `result.diagnostics` before you publish the file. Use `fidelityPolicy: 'strict'` to reject incomplete output.

## Convert a document

```ts
import { readFile, writeFile } from 'node:fs/promises';
import { exportPdf } from '@docx-editor.dev/docx-to-pdf';
import { googleFonts } from '@docx-editor.dev/fonts/google';

const source = await readFile('document.docx');
const result = await exportPdf(source, {
  fallbackFonts: googleFonts(),
  displayMode: 'proposed',
  comments: true,
});

await writeFile('document.pdf', result.bytes);

// Content that the PDF draws differently or leaves out. `information` needs no action.
for (const { severity, code, message } of result.diagnostics)
  if (severity !== 'information') console.warn(`${code}: ${message}`);
```

A `missing-glyph` diagnostic means that no font supplied some characters, and that text is missing from the PDF. Conversion preserves the source DOCX. Browser applications must send the document to a Node.js server for conversion.

## Reuse a layout

Use `openDocumentForExport` and `exportPdfFrom` to reuse font resolution and layout. The session also works with Markdown's `exportMarkdownFrom`. Dispose the session after all exports, including failed exports. For an example, see [Compare PDF and Markdown conversion](docs/markdown-contract.md#reuse-one-session).

## Configure output

| Option | Default | Behavior |
| --- | --- | --- |
| `fidelityPolicy` | `'best-effort'` | Returns available output with diagnostics. Use `'strict'` to reject unsupported or approximate output. |
| `displayMode` | `'all-markup'` | Shows tracked insertions and deletions. Use `'proposed'` for the text with all changes accepted or `'original'` for the original content. |
| `comments` | `true` | Includes native PDF annotations. Set to `false` to omit them. |
| `useSystemFonts` | `true` | Searches standard operating system directories for supported font files. Set to `false` to disable this search. |
| `timeoutMs` | `60000` | Sets the conversion deadline in milliseconds. |
| `maxOutputBytes` | `67108864` | Limits output to 64 MiB. You can lower this limit. |
| `maxPages` | `10000` | Limits output pages after layout. You can lower this limit. |
| `signal` | — | Cancels conversion through an `AbortSignal`. |

Before version 2.45, `fidelityPolicy` defaulted to `'strict'`. To keep refusing unsupported or approximate output, pass `fidelityPolicy: 'strict'`.

The result includes `bytes`, `pageCount`, `layoutRevision`, `displayMode`, `fontResolution`, `diagnostics`, and `timings`. Timings report milliseconds spent opening the document, laying out pages, painting content, and encoding the PDF. Each result owns its byte buffer.

### Fonts

Use `fonts` to provide font sources before the installed and packaged sources. Use `fallbackFonts` to add sources after the packaged fonts. The exporter also reads embedded fonts before using a generic substitute for an unresolved family. Use `lastResortFonts` after embedded fonts and before generic substitutes.

`glyphFallbacks` specifies an ordered list of fonts for missing glyphs. The defaults cover symbols, Arabic, Hebrew, and mathematics. Their font files ship in `@docx-editor.dev/fonts`, and the editor uses the same fallback rules. They also cover CJK text when `@docx-editor.dev/fonts-cjk` is installed. For Twemoji Mozilla and Noto Emoji, [call `prepareEmojiFonts()` at startup](docs/fonts.md#save-emoji-fonts-for-pdf-export). Emoji from a COLR font retain their palette colors and extractable text.

`fontPolicy` controls font-source failures and family coverage. `fidelityPolicy: 'best-effort'`, the default, uses substitutes that can change pagination and reports them. `fidelityPolicy: 'strict'` rejects them. Inspect `result.fontResolution` for selected faces and source failures.

For optional fallback rejections, see [Separate font policy from PDF policy](docs/fonts.md#separate-font-policy-from-pdf-policy).

For custom font files and policy choices, see [Configure PDF fonts](docs/fonts.md).

### Comments

Comments become range highlights or text notes. PDF viewers determine whether they display authors, dates, replies, and resolved state. Cross-page comments create an annotation on each affected page. Comments without a visible anchor become labeled notes on the first page.

Editing PDF annotations does not update the DOCX.

## Supported content

- Searchable multilingual text, small caps, text decorations, and tab leaders.
- Arabic joining across formatting runs and logical text order for Arabic, Persian, and Hebrew text extraction.
- Synthetic bold and italic when selected font faces lack those variants.
- Static TrueType and CFF fonts, including selected faces from font collections.
- Page sizes, page frames, headers, footers, footnotes, and endnotes.
- Text and image list markers, paragraph fills, and paragraph borders.
- Table text, including top-to-bottom and bottom-to-top labels, shading, and resolved borders.
- Textboxes and structured equations.
- Supported vector shapes, horizontal and vertical lines, and outlines that retain their full width.
- PNG and JPEG images with cropping, transforms, alpha transparency, and fixed opacity.
- Links, destinations, document metadata, and comments.

The converter reads PNG and JPEG images even when DOCX metadata declares another supported raster format. Supported declarations include PNG, JPEG, GIF, BMP, and WebP.

## Limitations

The converter includes `@docx-editor.dev/pro/drawing`. It renders charts, DrawingML diagrams, shape effects, VML text paths, and EMF and WMF pictures. It cannot render treemap, sunburst, or map charts. It also cannot combine pie or radar plots with other plot types. For these charts, the converter uses the saved fallback picture when available. Otherwise, it omits the chart and reports a `drawing` diagnostic. Strict export rejects the document.

Unsupported drawings, equation fallbacks, some revision display options, and other unsupported media produce diagnostics. The converter does not support brightness or grayscale adjustments.

The writer embeds a variable font as a static instance at the weight that layout used. It cannot embed fonts that prohibit embedding or subsetting, or fonts in unsupported containers. By default, export omits text it cannot draw and reports diagnostics such as `missing-glyph` or `font-embedding`. Use `fidelityPolicy: 'strict'` to reject incomplete output.

The converter does not support tagged PDF, PDF/A, encryption, or forms.

## Errors and resource limits

| Error | Cause |
| --- | --- |
| `PdfDocumentOpenError` | Core rejected the input document. Inspect `reason` and `detail`. |
| `PdfFidelityError` | Strict export encountered unsupported or approximate content. Inspect `diagnostics`. |
| `ExportResourceError` | Cancellation, deadlines, font-policy refusals, or layout failures. Inspect `code`. |
| `PdfWorkLimitError` | Content exceeded a processing limit. |
| `PdfOutputLimitError` | Encoded bytes exceeded `maxOutputBytes`. Inspect `limit` and `actual`. Extends `PdfEncodingError`. |
| `PdfPageLimitError` | Layout exceeded `maxPages`. Inspect `limit` and `actual`. Extends `RangeError`. |
| `PdfEncodingError` | PDF encoding failed. Inspect `cause`. |
| `PdfPoolQueueFullError` | A worker pool refused a document because its queue is full. Its `code` is `poolQueueFull`. Retry later or raise `maxQueue`. |
| `TypeError` or `RangeError` | An argument is invalid or a size limit was exceeded. |

The writer compresses content streams and embeds font subsets. It retains layout records and font data until conversion finishes. Core's resource limits also apply.

Cancellation is checked between layout, paint, and encoding batches. Synchronous font and image operations cannot be interrupted mid-call. For a hard deadline or a heap limit for each document, convert with a pool from `createPdfExportPool`. See [PDF export speed and scaling](docs/scaling.md).

## Developer guides

- [Compare PDF and Markdown conversion](docs/markdown-contract.md): shared controls and intentional differences.
- [PDF export API](docs/api.md): options, result fields, diagnostics, stable error codes, and resource boundaries.
- [Configure PDF fonts](docs/fonts.md): custom files, source order, policies, and troubleshooting.
- [Integrate PDF conversion](docs/integrations.md): HTTP responses, Next.js, deployment, and batches.
- [PDF export speed and scaling](docs/scaling.md): warm-up, worker pools, deadlines, pool errors, monitoring, batches, and memory limits.

## Run the demo

From the repository root, run:

```sh
bun install
bun run dev:pdf
```

Open <http://127.0.0.1:5180>. For upload limits, server configuration, and production commands, see the [demo README](../../examples/docx-to-pdf/README.md).
