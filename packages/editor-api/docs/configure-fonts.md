<!-- Generated from docs/site/content/recipes by scripts/sync-agent-docs.mjs. Edit the source and run `bun run docs:agent`. -->

# Configure fonts

Line and page breaks depend on the font files that measure the text. Give the editor and the converters the same font sources, so they break lines at the same places.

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

## Use the same fonts in PDF and Markdown conversion

On a server, read local font files through a fetcher, and turn off the server's installed fonts:

```ts
import { customFonts } from '@docx-editor.dev/core/editor';
import { createPackagedFileFetch } from '@docx-editor.dev/core/export';
import { exportMarkdown } from '@docx-editor.dev/docx-to-markdown';
import { exportPdf } from '@docx-editor.dev/docx-to-pdf';
import { FONT_ASSET_ROOT, packagedFonts } from '@docx-editor.dev/fonts';

const brandDirectory = new URL('./brand-fonts/', import.meta.url);
const maxBytes = 16 * 1024 * 1024;

const fonts = [
  customFonts({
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
    fetcher: createPackagedFileFetch({ trustedRoot: brandDirectory, maxBytes }),
  }),
  packagedFonts({
    fetcher: createPackagedFileFetch({ trustedRoot: new URL('./', FONT_ASSET_ROOT), maxBytes }),
  }),
];

export async function convert(bytes: Uint8Array) {
  const pdf = await exportPdf(bytes, { fonts, useSystemFonts: false });
  const markdown = await exportMarkdown(bytes, { fonts });
  return { pdf, markdown };
}
```

- List the same faces and substitutes as in the browser. A face that one side lacks, such as bold, is drawn as a synthesized style there, and lines can break differently.
- `googleFonts()` loads files over the network, so this example leaves it out. A family that only the Google catalog serves draws in a fallback face here, and the export reports it. To keep it, serve the catalog files yourself with `googleFonts({ source })`.
- `pdf.diagnostics` names each family drawn in a face of other widths, the same families as the editor's font notice. Pass `fidelityPolicy: 'strict'` to refuse such a document instead.
- `pdf.fontResolution` and `markdown.fontResolution` show the face that drew each family, with the `match` of each substitution.

## See also

- [Fonts and measurement](https://www.docx-editor.dev/docs/2.x/guides/fonts), including [Define your own substitutes](https://www.docx-editor.dev/docs/2.x/guides/fonts#define-your-own-substitutes)
- [Font resolution](https://www.docx-editor.dev/docs/2.x/guides/font-resolution), with the built-in substitution table
- [PDF fonts](https://www.docx-editor.dev/docs/2.x/export/pdf/fonts)
