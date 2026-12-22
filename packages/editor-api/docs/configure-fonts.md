<!-- Generated from docs/site/content/recipes by scripts/sync-agent-docs.mjs. Edit the source and run `bun run docs:agent`. -->

# Configure fonts

Line and page breaks depend on the font files that measure the text. Give the editor and the converters the same font sources, so they break lines at the same places.

## Check whether your fonts are covered

The packaged and Google Fonts sources draw these document fonts in free faces. A face with the same widths breaks lines at the same places as the original.

| Document font      | `packagedFonts()`                    | `googleFonts()`                  |
| ------------------ | ------------------------------------ | -------------------------------- |
| Calibri            | Carlito (same widths)                | Carlito (same widths)            |
| Cambria            | Caladea (same widths)                | Packaged face                    |
| Times New Roman    | Liberation Serif (same widths)       | Tinos (same widths)              |
| Arial, Helvetica   | Liberation Sans (same widths)        | Arimo (same widths)              |
| Courier New        | Liberation Mono (same widths)        | Cousine (same widths)            |
| Century Gothic     | TeX Gyre Adventor (widths within 1%) | Packaged face                    |
| Segoe UI           | Selawik (same widths)                | Packaged face                    |
| Georgia            | Liberation Serif (different widths)  | Gelasio (same widths)            |
| Consolas           | —                                    | Anonymous Pro (widths within 1%) |
| Lucida Console     | —                                    | Cousine (widths within 1%)       |
| Calibri Light      | Carlito (similar widths)             | Carlito (similar widths)         |
| Corbel             | Carlito (similar widths)             | Carlito (similar widths)         |
| Constantia         | —                                    | PT Serif (similar widths)        |
| Verdana            | Liberation Sans (different widths)   | —                                |
| Cambria Math       | Noto Sans Math (different widths)    | —                                |
| Traditional Arabic | Noto Sans Arabic (different widths)  | —                                |
| Simplified Arabic  | Noto Sans Arabic (different widths)  | —                                |
| Arabic Typesetting | Noto Sans Arabic (different widths)  | —                                |
| Sakkal Majalla     | Noto Sans Arabic (different widths)  | —                                |
| Andalus            | Noto Sans Arabic (different widths)  | —                                |

A family that is not in the table, such as Aptos or Garamond, draws in Liberation Sans or Liberation Serif. The editor then shows a font notice, and PDF and Markdown conversion report the family. With `googleFonts()`, Chinese, Japanese, and Korean fonts draw in the Noto face for their region. Without it, they draw in the one CJK face of `@docx-editor.dev/fonts-cjk`, which has Japanese glyph forms. To fix a family, see [When the font notice appears](#when-the-font-notice-appears).

## Supply fonts in the editor

Put your own files first, then the packaged substitutes, then the Google Fonts catalog. The first source that supplies a face wins.

**React**

```tsx
import { customFonts } from '@docx-editor.dev/core/editor';
import { packagedFonts } from '@docx-editor.dev/fonts';
import { googleFonts } from '@docx-editor.dev/fonts/google';
import { DocxEditor, useFonts } from '@docx-editor.dev/react';

const brandFonts = customFonts({
  sources: [
    { url: '/fonts/AcmeSans-Regular.ttf', family: 'Acme Sans', weight: 400, style: 'normal' },
    { url: '/fonts/AcmeSans-Bold.ttf', family: 'Acme Sans', weight: 700, style: 'normal' },
  ],
  // Draw documents that name an older brand font, or Corbel, in Acme Sans.
  substitute: {
    'Acme Sans Legacy': 'Acme Sans',
    Corbel: { family: 'Acme Sans', match: 'similar' },
  },
});

export function Editor({ bytes }: { bytes: Uint8Array }) {
  const fonts = useFonts(brandFonts, packagedFonts(), googleFonts());
  return <DocxEditor document={bytes} fonts={fonts} />;
}
```

**Vue**

```vue
<script setup lang="ts">
import { customFonts } from '@docx-editor.dev/core/editor';
import { packagedFonts } from '@docx-editor.dev/fonts';
import { googleFonts } from '@docx-editor.dev/fonts/google';
import { DocxEditor, useFonts } from '@docx-editor.dev/vue';

defineProps<{ bytes: Uint8Array }>();
const brandFonts = customFonts({
  sources: [
    { url: '/fonts/AcmeSans-Regular.ttf', family: 'Acme Sans', weight: 400, style: 'normal' },
    { url: '/fonts/AcmeSans-Bold.ttf', family: 'Acme Sans', weight: 700, style: 'normal' },
  ],
  // Draw documents that name an older brand font, or Corbel, in Acme Sans.
  substitute: {
    'Acme Sans Legacy': 'Acme Sans',
    Corbel: { family: 'Acme Sans', match: 'similar' },
  },
});
const fonts = useFonts(brandFonts, packagedFonts(), googleFonts());
</script>

<template>
  <DocxEditor :document="bytes" :fonts="fonts" />
</template>
```

- A substitute value names a family in `sources`. A family name alone means the same widths (`match: 'metric'`). Mark any other substitute `match: 'similar'`, so that the font notice reports the family.
- `googleFonts({ substitute })` takes the same values, and `null` stops it from loading its built-in substitute for a family.
- `customFonts()` and `googleFonts()` throw a `TypeError` for an invalid entry when you create the source.

For emoji, [add `emojiFonts()` to `useFonts()`](https://www.docx-editor.dev/docs/2.x/guides/fonts#load-emoji-fonts-on-demand). For offline PDF export, [save both fonts during deployment](https://www.docx-editor.dev/docs/2.x/export/pdf/fonts#save-emoji-fonts-for-pdf-export).

## Use the same fonts in PDF and Markdown conversion

PDF and Markdown conversion add the packaged substitutes themselves, so list only your own files. On a server, read them through `createPackagedFileFetch`, and turn off the server's installed fonts:

```ts
import { createPackagedFileFetch, customFonts, exportPdf } from '@docx-editor.dev/docx-to-pdf';
import { exportMarkdown } from '@docx-editor.dev/docx-to-markdown';

const brandDirectory = new URL('./brand-fonts/', import.meta.url);

const fonts = customFonts({
  sources: [
    {
      url: new URL('AcmeSans-Regular.ttf', brandDirectory).href,
      family: 'Acme Sans',
      weight: 400,
      style: 'normal',
    },
    {
      url: new URL('AcmeSans-Bold.ttf', brandDirectory).href,
      family: 'Acme Sans',
      weight: 700,
      style: 'normal',
    },
  ],
  substitute: {
    'Acme Sans Legacy': 'Acme Sans',
    Corbel: { family: 'Acme Sans', match: 'similar' },
  },
  fetcher: createPackagedFileFetch({ trustedRoot: brandDirectory, maxBytes: 16 * 1024 * 1024 }),
});

export async function convert(bytes: Uint8Array) {
  const pdf = await exportPdf(bytes, { fonts, useSystemFonts: false });
  const markdown = await exportMarkdown(bytes, { fonts });
  return { pdf, markdown };
}
```

- `@docx-editor.dev/docx-to-markdown` exports the same `customFonts` and `createPackagedFileFetch`. Import them from the converter that you use.
- Use absolute `file:` URLs, as `new URL(file, directory).href` gives. A server has no page URL to resolve a relative URL against.
- List the same faces and substitutes as in the browser. A face that one side lacks, such as bold, is drawn as a synthesized style there, and lines can break differently.
- `googleFonts()` loads files over the network, so this example leaves it out. A family that only the Google catalog serves draws in a fallback face here, and the export reports it. To keep it, serve the catalog files yourself with `googleFonts({ source })`.
- `pdf.diagnostics` and `markdown.warnings` name each family drawn in a face of other widths, with the code `font-substitution`. These are the same families as the editor's font notice. Pass `fidelityPolicy: 'strict'` to refuse such a document instead.

## When the font notice appears

The notice names each family that draws in a face of other widths. For each family, choose one action:

| You have | Do this |
| --- | --- |
| The original font files, with a license to use them | Add them to `sources` under the family name that the document uses. |
| A font with the same widths | Map the family to it with `substitute`, for example `{ 'Acme Sans Legacy': 'Acme Sans' }`. The notice no longer names the family. |
| Only a font of the same style | Map the family with `match: 'similar'`. The text draws in your font, and the notice still names the family, because lines can break at other places. |

A Chinese, Japanese, Korean, mathematics, symbol, Arabic, or emoji fallback face supplies the glyphs only. PDF reports it as `information`, Markdown conversion gives no warning, and both strict policies accept it.

## Troubleshoot

| Message | Cause | Fix |
| --- | --- | --- |
| `networkError: fetch failed` | Node.js `fetch` cannot read `file:` URLs. | Pass `fetcher: createPackagedFileFetch({ trustedRoot, maxBytes })`. |
| `a source url must be absolute` | A relative URL on a server. | Use `new URL('Font.ttf', import.meta.url).href`. |
| `httpError` with status 404 | The file is missing, or outside `trustedRoot`. | Check the path, and that `trustedRoot` contains it. |
| `substitute[...] names ..., which sources does not list` | The target family is not in `sources`. | Use a family from the listed families in the message. |
| `font-substitution` for a family that you mapped | The substitute is marked `similar` or `coverage`. | Expected. Use a font with the same widths to remove it. |

## See also

- [Fonts and measurement](https://www.docx-editor.dev/docs/2.x/guides/fonts), including [Define your own substitutes](https://www.docx-editor.dev/docs/2.x/guides/fonts#define-your-own-substitutes)
- [Font resolution](https://www.docx-editor.dev/docs/2.x/guides/font-resolution), with the built-in substitution table
- [PDF fonts](https://www.docx-editor.dev/docs/2.x/export/pdf/fonts)
