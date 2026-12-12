<p align="center">
  <a href="https://www.docx-editor.dev/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/eigenpal/docx-editor/main/.github/assets/readme-logo-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/eigenpal/docx-editor/main/.github/assets/readme-logo-light.svg" />
      <img src="https://raw.githubusercontent.com/eigenpal/docx-editor/main/.github/assets/readme-logo-light.svg" alt="DOCX Editor by EigenPal" width="320" height="90" />
    </picture>
  </a>
</p>

# DOCX to Markdown

Use `@docx-editor.dev/docx-to-markdown` to convert DOCX files to Markdown. The result includes the body, pages, headers, footers, comments, and tracked changes.

[Try the DOCX to Markdown demo](https://docx-to-markdown.docx-editor.dev/) or read the [Markdown export guide](https://www.docx-editor.dev/docs/2.x/export/markdown).

## Before you begin

For Node.js, use version 20.16.0 or later in the 20.x release line, or version 22.3.0 or later. The converter requires WebAssembly and uses bundled fonts by default.

## Install the package

```sh
npm install @docx-editor.dev/docx-to-markdown @docx-editor.dev/core @docx-editor.dev/fonts
```

`@docx-editor.dev/core` is a required peer dependency. Install a version that satisfies the converter's peer dependency range and commit your lockfile.

## Set up fonts

Markdown export uses substitutes from `@docx-editor.dev/fonts` automatically. It skips system fonts when you call `exportMarkdown()`. To match PDF page breaks, [open one PDF session](https://www.docx-editor.dev/docs/2.x/export/pdf/markdown-contract#export-both-formats-from-one-session) and pass it to `exportMarkdownFrom()` and `exportPdfFrom()`.

For online conversion, we recommend `fallbackFonts: googleFonts()`. It requests missing faces after local sources and packaged substitutes. Requests can reveal font families to the CDN. For private documents, supply local fonts through `fonts`.

Check `result.fontResolution` for the fonts that the converter selected.

## Convert a DOCX file

The following example reads a local file in Node.js:

```ts
import { readFile } from 'node:fs/promises';
import { exportMarkdown } from '@docx-editor.dev/docx-to-markdown';
import { googleFonts } from '@docx-editor.dev/fonts/google';

const docxBytes = await readFile('document.docx');
const result = await exportMarkdown(docxBytes, { fallbackFonts: googleFonts() });
console.log(result.markdown);

// Omitted content and font problems that can move page breaks.
for (const { code, message } of result.warnings) console.warn(`${code}: ${message}`);
```

## Include images

Set `images: true` to include image links and extracted bytes:

```ts
const result = await exportMarkdown(docxBytes, { images: true });
```

`result.media` contains image bytes and their page occurrences. See [image workflows](docs/images.md) to save a folder, download a ZIP, or return hosted URLs.

### Preserve displayed image sizes

Use `images: { syntax: 'html' }` to include displayed sizes in generated `<img>` tags. Dimensions use whole CSS pixels. Configure your renderer to allow sanitized HTML and retain `width` and `height`. The default Markdown syntax has no size attributes.

For custom previews, use `displayWidthPx` and `displayHeightPx`. Asset `pixelWidth` and `pixelHeight` describe the image file. The converter omits crop, rotation, and floating text wrapping. See [Preserve displayed image sizes](docs/images.md#preserve-displayed-image-sizes).

## Read page output

The document layout engine calculates page breaks.

```ts
for (const page of result.pages) {
  console.log(page.number, page.markdown);
  console.log(page.headerMarkdown, page.footerMarkdown);
}
```

`result.markdown` contains continuous document text without page separators. Use it for an unpaged `.md` download. Headers and footers stay in `result.pages`.

For search and AI ingestion, use `{ displayMode: 'proposed' }` to show pending insertions and hide pending deletions. The default, `'all-markup'`, shows both.

## Configure fonts for accurate layout

Fonts determine line wrapping, table row heights, and the page boundaries in `result.pages`. Markdown does not preserve the DOCX font family, but the converter needs font measurements to calculate layout.

Start with the bundled substitutes for common document fonts. A family that no source supplies takes a bundled fallback face, by the same rules as the editor and PDF export; the converter reports it as `font-substitution`. The converter loads no symbol, mathematics, Arabic, or emoji fallback face, so a line with a character that its font lacks can differ from the editor. Use `fonts` to supply the author's licensed fonts or override a substitute. Use `fallbackFonts: googleFonts()` to load missing faces from Google Fonts; it requires network access and does not override faces already resolved by earlier sources.

See [font setup and troubleshooting](docs/fonts.md) for runnable examples, resolution reports, and guidance on matching page references to the source document.

## Runtime and output

For Next.js, use the Node.js runtime and [server package configuration](docs/integrations.md#nextjs). Edge runtimes are not supported.

Page breaks depend on fonts, document features, and revision mode; they can differ from the application that created the document. Store the document version with page citations. `result.warnings` reports omitted content and font problems. Images are omitted unless enabled. See [output limits](docs/api.md#markdown-limitations) before using the output as a complete transcription.

The package uses the Apache 2.0 license, including comment and tracked-change extraction. Bundled fonts retain their own open-source licenses.

## Next steps

- [Configure fonts and troubleshoot page layout](docs/fonts.md).
- [Include and deliver images](docs/images.md).
- [Connect the converter to your application](docs/integrations.md).
- [Review export options and result fields](docs/api.md).
