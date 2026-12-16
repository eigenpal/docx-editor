# Configure PDF fonts

Fonts determine line breaks, page counts, and the glyphs embedded in PDF output. The converter uses installed fonts and packaged substitutes by default.

## Set up fonts

PDF export searches the Node.js host for installed fonts by default. It then checks substitutes from `@docx-editor.dev/fonts`. A server cannot read fonts on a visitor's computer. Set `useSystemFonts: false` for consistent font selection across hosts.

For online conversion, we recommend `fallbackFonts: googleFonts()`. It requests missing faces after local sources and packaged substitutes. Requests can reveal font families to the CDN. For private documents, supply local fonts through `fonts`.

With default sources, direct matches produce no setup message. Each worker warns once about substitutions or missing styles. It logs one separate error if a requested family lacks coverage. Check `result.fontResolution` for each document.

If a font problem can omit text, the converter logs an error for each affected PDF. Check `result.diagnostics` before you publish the file. Use `fidelityPolicy: 'strict'` to reject incomplete output.

Install `@docx-editor.dev/fonts` as a direct dependency to import the resolver.

```js
import { readFile } from 'node:fs/promises';
import { exportPdf } from '@docx-editor.dev/docx-to-pdf';
import { googleFonts } from '@docx-editor.dev/fonts/google';

const result = await exportPdf(await readFile('document.docx'), {
  fallbackFonts: googleFonts(),
});
console.log(result.fontResolution);
```

## Choose a source

| Need | Configuration |
| --- | --- |
| Use default font sources | Omit font options. |
| Keep font selection consistent across hosts | Set `useSystemFonts: false` and pin package versions. |
| Override an installed or packaged face | Supply `fonts`. |
| Supply faces absent from packaged sources | Supply `fallbackFonts`. |
| Keep embedded faces before your final fallback | Supply `lastResortFonts`. |

Sources resolve in this order:

1. Your `fonts` sources.
2. Installed fonts, unless `useSystemFonts` is `false`.
3. Packaged substitutes.
4. Your `fallbackFonts` sources.
5. Supplemental packaged faces, including `@docx-editor.dev/fonts-cjk` when it is installed.
6. Document-embedded fonts.
7. Your `lastResortFonts` sources.
8. Generic substitutes for unresolved families.

Earlier sources take priority. Each option accepts one source or an ordered array of sources.

Installed fonts come from the operating system's font folders. On macOS, these folders include the fonts that office suites install. Export reads each installed font file's own family name, so a font resolves by the name that the document uses, not by its file name. If an installed family has no bold or italic face, the nearest face draws the text with a synthesized style. Export never reads an installed copy of a face that the packages ship. The list of installed fonts is built once per process. Each font file is read once and kept for later exports in the same process, up to 128 MiB, and it is read again when the file changes. Because the result depends on the installed fonts, two machines with different fonts can produce different PDF files. To get the same output on every machine, set `useSystemFonts: false` and supply the fonts that you need. Markdown conversion never reads installed fonts, so set `useSystemFonts: false` when PDF and Markdown output must report the same substitutes.

Export rejects font faces that exceed the shaping byte limit. Later sources can supply usable faces. The resolution report retains rejected faces in `originFailures`. See [Separate font policy from PDF policy](#separate-font-policy-from-pdf-policy) for refusal rules. Use `defineFontResolver` for a resolver that reads the document's requested families. The `PdfFontOrigin` and `PdfFontsSource` types describe these inputs.

The default sources need no network access. A resolver that you supply can make network requests.

## Save emoji fonts for PDF export

If no font covers an emoji, the default export can omit it and report `missing-glyph`. This example uses `fidelityPolicy: 'strict'` to reject incomplete or approximate output.

Call `prepareEmojiFonts()` once at server startup. It saves both fonts and their notices in a writable directory. It reuses verified files on restart. System fonts and packaged substitutes stay enabled.

```ts
import { exportPdf } from '@docx-editor.dev/docx-to-pdf';
import { prepareEmojiFonts } from '@docx-editor.dev/fonts/server/node';

const emoji = await prepareEmojiFonts('./fonts');

export async function generatePdf(docx: Uint8Array) {
  const { bytes } = await exportPdf(docx, { fallbackFonts: emoji, fidelityPolicy: 'strict' });
  return bytes;
}
```

For read-only servers, run `prepareEmojiFonts()` during the build. Deploy the directory with `EMOJI-NOTICES.txt`. Use `localEmojiFonts('./fonts')` from the same module at runtime to prevent downloads.

## Add Chinese, Japanese, and Korean text

The converter package does not include a Chinese, Japanese, or Korean (CJK) font. If your server has no suitable font, install the optional package:

```sh
npm install @docx-editor.dev/fonts-cjk
```

The converter declares this package as an optional peer dependency. Install a version that satisfies its peer dependency range. The converter finds the package at runtime and needs no configuration. Its Noto Sans CJK JP font supplies CJK characters that earlier sources do not cover. It also substitutes for unavailable families such as SimSun, MS Mincho, and Malgun Gothic.

If you previously relied on bundled CJK coverage, add this package to your production dependencies. Keep the package external to your server bundle. Retain its `dist/` and `assets/` directories in their package locations. Include its license files when distributing the package.

You can omit the package when installed fonts or your supplied fonts cover every required character. An installed package with missing or unreadable assets reports `font-origin-failed`. Inspect `result.fontResolution.originFailures` for the cause.

When `useSystemFonts` is `true`, suitable installed fonts take priority. Setting `useSystemFonts: false` still permits the optional package and fonts that you supply.

If no source covers a CJK character, export reports `missing-glyph`, and strict export fails. When the optional package is absent, the diagnostic names it. An unavailable CJK family uses a generic substitute and reports `font-substitution`.

### CJK package API

`@docx-editor.dev/fonts-cjk` runs on Node.js `^20.16.0 || >=22.3.0`. It exports the font family and its local file URL:

| Export | Type | Value |
| --- | --- | --- |
| `NOTO_SANS_CJK_JP_FAMILY` | String literal | `'Noto Sans CJK JP'` |
| `NOTO_SANS_CJK_JP_URL` | `URL` | A `file:` URL for `assets/NotoSansCJKjp-Regular.otf`. |

Use the URL to read the font directly:

```ts
import { readFile } from 'node:fs/promises';
import { NOTO_SANS_CJK_JP_FAMILY, NOTO_SANS_CJK_JP_URL } from '@docx-editor.dev/fonts-cjk';

const fontBytes = new Uint8Array(await readFile(NOTO_SANS_CJK_JP_URL));
console.log(NOTO_SANS_CJK_JP_FAMILY, fontBytes.byteLength);
```

Automatic PDF fallback needs no direct import. If you supply `glyphFallbacks`, your list replaces the defaults. For this fallback, add an entry with `family: NOTO_SANS_CJK_JP_FAMILY`, `weight: 400`, and `style: 'normal'`.

### CJK font coverage and licensing

The package supplies Noto Sans CJK JP Regular as an OpenType font with CFF outlines. It contains one weight (`400`) and one style (`'normal'`). PDF export can synthesize bold and italic from the regular face.

The package contains the Japanese regional face, without separate Chinese or Korean regional faces. Substitution can change glyph forms, line breaks, and page counts. Supply your own font through `fonts` when you need a specific regional face or designed style.

The Node.js entry reads its font from disk without network access. It does not bundle the font into JavaScript. For browser loading, see the README of `@docx-editor.dev/fonts-cjk`.

The package code uses the Apache License 2.0. The font uses the SIL Open Font License, Version 1.1. The PDF converter uses the separate EigenPal Pro License.

## Export Arabic and Hebrew text

Default fallback fonts cover Arabic and Hebrew. Arabic fallback selection requires a font with Arabic shaping support. Arabic joining continues across formatting runs, including changes in text color. Some readers sort extracted text by page position. In pdfplumber, use `page.extract_text(char_dir_render="rtl")` for regions with only right-to-left text. Mixed-direction text can follow a different reading order in each reader.

When a selected face lacks bold or italic variants, the writer can draw synthetic styles. It preserves text extraction and glyph positions. To use your own designed variants, supply separate regular, bold, italic, and bold-italic font files.

## Supply a font file

Use `createFontSource` from the converter package to validate your font bytes. This example expects your licensed regular font file and a document that requests `Application Sans`:

```ts
import { readFile, writeFile } from 'node:fs/promises';
import { createFontSource, exportPdf } from '@docx-editor.dev/docx-to-pdf';

const fontBytes = new Uint8Array(await readFile('ApplicationSans.ttf'));
const admitted = createFontSource(fontBytes, {
  family: 'Application Sans',
  weight: 400,
  style: 'normal',
});
if ('failure' in admitted) {
  throw new Error(admitted.failure.diagnostic ?? admitted.failure.reason);
}

const source = await readFile('document.docx');
const result = await exportPdf(source, {
  useSystemFonts: false,
  fonts: { sources: [admitted.source] },
});
await writeFile('document.pdf', result.bytes);
```

Register bold, italic, and bold-italic files separately when the document needs those faces. Use weights `400` and `700`, with styles `'normal'` and `'italic'`. Check your font license before embedding its bytes. The writer rejects prohibited embedding, prohibited subsetting, and unsupported font containers. It embeds a variable font as a static instance at the weight that layout used.

## Draw a document font in another face

To draw a family that a document names in one of your own fonts, pass `customFonts({ sources, substitute })` in `fonts`. On a server, read the files through `createPackagedFileFetch`. The converter exports both functions, and it adds the bundled substitutes itself:

```ts
import { createPackagedFileFetch, customFonts, exportPdf } from '@docx-editor.dev/docx-to-pdf';

const brandDirectory = new URL('./brand-fonts/', import.meta.url);
const fonts = customFonts({
  sources: [
    {
      url: new URL('AcmeSans-Regular.ttf', brandDirectory).href,
      family: 'Acme Sans',
      weight: 400,
      style: 'normal',
    },
  ],
  substitute: {
    'Acme Sans Legacy': 'Acme Sans',
    Corbel: { family: 'Acme Sans', match: 'similar' },
  },
  fetcher: createPackagedFileFetch({ trustedRoot: brandDirectory, maxBytes: 16 * 1024 * 1024 }),
});

const result = await exportPdf(docxBytes, { fonts, useSystemFonts: false });
```

A substitute marked `similar` or `coverage` gets a `font-substitution` diagnostic, the same families that the editor's font notice names. A family name alone means the same widths. Use the same sources in the browser editor for the same line breaks. See [Configure fonts](https://www.docx-editor.dev/docs/2.x/recipes/configure-fonts).

## Separate font policy from PDF policy

`fontPolicy: 'strict'` rejects incomplete family coverage and required font-source failures. It can reject conversion even when a later source supplies the requested font.

A shaping-limit rejection for an optional glyph fallback alone does not cause refusal. The report retains that rejection. Other source failures still cause refusal. An optional fallback family appears in the effective `glyphFallbacks` list. It is absent from the document's requested families and is not the configured default font.

Complete coverage can include substitutions; it does not prove original font selection. A face drawn as a synthesized style of another face of its family does not count as coverage, so the family is partial.

`fidelityPolicy: 'strict'` rejects unsupported or approximate PDF output. It permits the packaged metric substitutes and the CJK, mathematics, symbol, Arabic, and emoji fallback faces, but rejects other faces of other widths that can change page breaks. The default, `'best-effort'`, reports them as diagnostics. It does not automatically enable strict font policy. Missing glyphs still cause strict PDF fidelity to fail, even when font policy permits an optional fallback rejection.

To require both checks, set both policies:

```ts
const result = await exportPdf(source, {
  fontPolicy: 'strict',
  fidelityPolicy: 'strict',
  useSystemFonts: false,
  onFontResolution(report) {
    console.table(report.families);
  },
});
```

The callback runs before a strict font refusal. Returned callback promises do not delay conversion.

## Inspect font evidence

`result.fontResolution.families` records each family's coverage and selected faces. Inspect each face's `sourceFamily`, `via`, and `substitution` fields. `originFailures` retains source failures and their causes. `droppedEmbeddedFonts` identifies embedded faces rejected during font admission.

Each `font-origin-failed` diagnostic provides the source index, optional source name, and a guarded cause message. The `incomplete-font` diagnostic reports partial coverage and substituted variants within a family. It remains informational when `fontPolicy` permits recovery.

| Symptom | Action |
| --- | --- |
| Pages differ across hosts | Disable system fonts and use identical font bytes and package versions. |
| `font-substitution` diagnostic | Supply the requested family through `fonts` or review best-effort output. |
| Strict font policy rejects conversion | Inspect the callback report for failed sources and missing face variants. |
| Missing font assets after bundling | Keep converter packages external and copy their assets with deployment output. |
| Missing glyphs | Supply a face that contains the requested characters. For CJK text, install `@docx-editor.dev/fonts-cjk`. |

For server setup, see [Integrate PDF conversion](integrations.md).
