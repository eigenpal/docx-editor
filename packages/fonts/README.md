<p align="center">
  <a href="https://www.docx-editor.dev/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/eigenpal/docx-editor/main/.github/assets/readme-logo-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/eigenpal/docx-editor/main/.github/assets/readme-logo-light.svg" />
      <img src="https://raw.githubusercontent.com/eigenpal/docx-editor/main/.github/assets/readme-logo-light.svg" alt="DOCX Editor by EigenPal" width="320" height="90" />
    </picture>
  </a>
</p>

# @docx-editor.dev/fonts

Exact line and page breaks require the font files your document uses. Start with `packagedFonts()` and `googleFonts()`. Add `customFonts()` for licensed families. See the [recommended font setup](https://www.docx-editor.dev/docs/2.x/guides/fonts#recommended-setup).

<!-- font-substitutions:start — generated, edit packages/core/src/layout/font-substitution-table.ts -->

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

<!-- font-substitutions:end -->

Same widths means that the substitute has the advance widths of the original font for the characters it covers, so lines break at the same places. Widths within 1% means that text stays within 1% of the original width. A face of similar widths has the design class of the original and closer widths than the generic fallback face; the font notice still reports it. A dash means that the fallback face of the font's class draws the text. Kerning and glyph differences can still change line breaks. For the original glyphs, supply licensed font bytes through `customFonts()` from `@docx-editor.dev/core/editor`.

The package ships Caladea 1.002, which keeps the advance widths and line height of Cambria. Later Caladea releases, including the Google Fonts build, change them. TeX Gyre Adventor is slightly narrower than Century Gothic; the measured difference stays within 1% in `bun run --filter '@docx-editor.dev/fonts' width:check`. Selawik takes Segoe UI's line height. Selawik has no italic faces, so italic Segoe UI text uses the upright faces, slanted.

## Fallback faces

The editor uses fallback fonts for missing families or characters. Configure the same optional fonts for PDF export to keep line breaks consistent.

| Text | Fallback face |
| --- | --- |
| A missing family with a serif, sans-serif, or monospaced name | Liberation Serif, Liberation Sans, or Liberation Mono |
| Cambria Math, mathematical operators and letters | Noto Sans Math |
| Symbols, a missing symbol family | Noto Sans Symbols 2 |
| Arabic | Noto Sans Arabic |
| Emoji with [`emojiFonts()`](#load-emoji-fonts-on-demand) | Twemoji Mozilla, then Noto Emoji |

- A fallback face loads when the document's text needs it. A document whose fonts cover its text loads none.
- A family that the browser has installed keeps its own face.
- The font notice lists a family that renders in a fallback face with different widths.
- To turn off the symbol, mathematics, and Arabic faces, pass `packagedFonts({ fallbackFaces: false })`. The `allow` option does not limit them. Such a character then draws in a font that the browser picks, and its line can differ from PDF export.
- For Chinese, Japanese, and Korean text, add `cjkFonts()` from `@docx-editor.dev/fonts-cjk`.
- `GLYPH_FALLBACK_FACE_FAMILIES` lists the symbol, mathematics, and Arabic families.

`defaultFonts()` and `loadDefaultFonts()` load no fallback face. A custom resolver gets the same behavior when it serves these families under their own names.

`loadDefaultFonts()` and `defaultFonts()` load five package defaults: Calibri, Cambria, Times New Roman, Arial, and Courier New. To include Century Gothic and Segoe UI, pass `families: ALL_DEFAULT_FONT_FAMILIES`. Their substitutes add about 709 KB and 88 KB. Alternatively, `packagedFonts()` and `googleFonts()` load them from packaged assets when the document requests them.

## Load emoji fonts on demand

`packagedFonts()` excludes Twemoji Mozilla and Noto Emoji. Add `emojiFonts()` to load them from jsDelivr as needed. Include `@docx-editor.dev/fonts/licenses/EMOJI-NOTICES.txt` in your app’s notices.

```ts
import { emojiFonts } from '@docx-editor.dev/fonts/emoji';

const fonts = useFonts(packagedFonts(), googleFonts(), emojiFonts());
```

To host both files yourself, run this command and use `emojiFonts({ source: '/fonts' })`.

```sh
npx -p @docx-editor.dev/fonts docx-editor-fonts mirror public/fonts --emoji-only
```

The command includes the license notices. For PDF export, [use `prepareEmojiFonts()` from Node.js](https://www.docx-editor.dev/docs/2.x/export/pdf/fonts#save-emoji-fonts-for-pdf-export).

## Default family names

Use these names for the package's family lists and type:

| Preferred name              | Deprecated alias                 |
| --------------------------- | -------------------------------- |
| `DefaultFontFamily`         | `WordDefaultFamily`              |
| `DEFAULT_FONT_FAMILIES`     | `WORD_DOCUMENT_DEFAULT_FAMILIES` |
| `ALL_DEFAULT_FONT_FAMILIES` | `ALL_WORD_DEFAULT_FAMILIES`      |

The deprecated names remain available. Both constant aliases reference the same arrays as their preferred names. The family lists and loaded font bytes do not change.

## Install the package

Install the fonts package and its required engine peer:

```sh
npm install @docx-editor.dev/fonts @docx-editor.dev/core
```

## Load fonts

Use `packagedFonts()` with `googleFonts()` to load document fonts on demand. See the [React and Vue setup examples](https://www.docx-editor.dev/docs/2.x/guides/fonts#recommended-setup).

```tsx
import { packagedFonts } from '@docx-editor.dev/fonts';
import { googleFonts } from '@docx-editor.dev/fonts/google';
import { DocxEditor, useFonts } from '@docx-editor.dev/react';

function Editor({ bytes }: { bytes: Uint8Array }) {
  const fonts = useFonts(packagedFonts(), googleFonts());
  return <DocxEditor document={bytes} fonts={fonts} />;
}
```

Call `useFonts()` inside a component.

Set `loading` on either resolver to choose how the faces of each family load:

| `loading` | Behavior |
| --- | --- |
| `'progressive'` (default) | The text switches to its own fonts when the faces it uses arrive, and the other faces load in the background. |
| `'eager'` | The text switches to its own fonts when every face of its families arrives. |
| `'lazy'` | Each face loads when the text first uses it. |

To load all 20 faces of the five default families before opening a document, use `defaultFonts()`. This loads 7.3 MB and avoids repagination when fonts arrive:

```ts
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { defaultFonts } from '@docx-editor.dev/fonts';

const fonts = await defaultFonts(); // Add families to load a subset.
const editor = createDocxEditor({ document: bytes, fonts });
```

## Relocate packaged fonts in Node or Bun

On Node.js, `fetch` cannot read `file:` URLs, so every packaged face fails with `fetch failed`. Pass a file fetcher:

```ts
import { createPackagedFileFetch } from '@docx-editor.dev/core/export';
import { FONT_ASSET_ROOT, packagedFonts } from '@docx-editor.dev/fonts';

const fonts = packagedFonts({
  fetcher: createPackagedFileFetch({
    trustedRoot: new URL('./', FONT_ASSET_ROOT),
    maxBytes: 16 * 1024 * 1024,
  }),
});
```

`defaultFonts()` and `loadDefaultFonts()` accept the same `fetcher` option. `createPackagedFileFetch` reads any directory in `trustedRoot`, so the same helper reads your own font files. For the editor and PDF conversion with the same fonts, see [Configure fonts](https://www.docx-editor.dev/docs/2.x/recipes/configure-fonts).

Reuse the same `fetcher` to share verified font bytes in memory. Canceling one request leaves downloads active when another document needs the same file.

For a single-file executable, copy the contents of the fonts package's `assets/` directory into a dedicated directory. Set `DOCX_EDITOR_FONT_ASSET_ROOT` before starting the process:

```bash
DOCX_EDITOR_FONT_ASSET_ROOT=/opt/my-app/fonts ./my-app
```

The directory must contain the packaged `.ttf` and `.otf` files with their original names. Use an absolute filesystem path or a `file:` URL. Relative paths, filesystem roots, and non-file URLs are ignored.

The package reads this setting when its module loads. Setting it after importing the package does not relocate the fonts. The setting changes packaged asset locations; it does not register custom fonts or enable a font source. Configure `packagedFonts()` or `defaultFonts()` as usual. Browser builds use their bundled asset URLs.

## Custom fonts for the editor

Use `customFonts()` to supply brand fonts or the licensed original fonts to the editor. Put it first so your supplied faces take precedence.

```tsx
import { customFonts } from '@docx-editor.dev/core/editor';
import { packagedFonts } from '@docx-editor.dev/fonts';
import { googleFonts } from '@docx-editor.dev/fonts/google';
import { DocxEditor, useFonts } from '@docx-editor.dev/react';

function Editor({ bytes }: { bytes: Uint8Array }) {
  const fonts = useFonts(
    customFonts({
      sources: [
        {
          url: '/fonts/AcmeSans-Regular.ttf',
          family: 'Acme Sans',
          weight: 400,
          style: 'normal',
        },
        {
          url: '/fonts/AcmeSans-Bold.ttf',
          family: 'Acme Sans',
          weight: 700,
          style: 'normal',
        },
      ],
      onFailure: (failure) => console.warn(failure.request.family, failure.reason),
    }),
    packagedFonts(),
    googleFonts()
  );
  return <DocxEditor document={bytes} fonts={fonts} />;
}
```

`customFonts()` downloads only the configured faces that the document's text uses. Creating the resolver does not fetch files. When text starts to use another face, such as bold text or a newly picked family, that face downloads then. The resolver skips faces supplied by earlier sources, matching the family name without case sensitivity and matching weight and style.

Every configured family appears in the picker before any download, including in blank documents. Select a font to apply it to document text.

The helper uses `loadFonts` for validation and caching. `onFailure` receives each failed face and defaults to `console.warn`. Cancellation does not trigger `onFailure`. Core registers the supplied bytes under private names, without changing fonts elsewhere in your app.

To draw a document font in one of your families, pass `substitute`. Each value names a family in `sources`. A family name alone means the same widths. Mark any other substitute `match: 'similar'`, so that the font notice reports the family:

```ts
const acmeSansFaces = [
  { url: '/fonts/AcmeSans-Regular.ttf', family: 'Acme Sans', weight: 400, style: 'normal' },
  { url: '/fonts/AcmeSans-Bold.ttf', family: 'Acme Sans', weight: 700, style: 'normal' },
] as const;

customFonts({
  sources: acmeSansFaces,
  substitute: {
    'Acme Sans Legacy': 'Acme Sans',
    Corbel: { family: 'Acme Sans', match: 'similar' },
  },
});
```

Because `customFonts()` comes first, its substitutes replace the built-in substitutes of `packagedFonts()` and `googleFonts()`.

`loadFonts()` from Core remains the lower-level eager loader. It starts loading every listed source when called and returns validated bytes with a typed `failures` list.

## Font registration

`defaultFonts()` and `packagedFonts()` supply font bytes for the editor. Core registers these bytes under private font names. Your app's header and sidebar keep their existing fonts. Native fonts remain available for glyphs missing from the substitutes.

### Upgrade from page-wide registration

Before 2.18.0, loaders could register substitutes under public names such as `Arial`. From 2.18.0, font loaders supply bytes for private editor registration only. If you already pass `packagedFonts()` or `defaultFonts()` through the editor's `fonts` option, keep that configuration.

The `packagedFonts` option `install` is deprecated and ignored, including `true`. Remove it while keeping your other loader options:

```diff
- fonts: packagedFonts({ install: true, onFailure })
+ fonts: packagedFonts({ onFailure })
```

`installDefaultFontFaces()` is deprecated. It does nothing and resolves to `0`, without fetching or registering fonts. Remove its calls and supply `packagedFonts()` or `defaultFonts()` through the editor's `fonts` option instead. `defaultFonts()` has no `install` option. `loadDefaultFonts()` remains bytes-only.

If surrounding app text relied on these public fonts, configure those fonts separately with your app's CSS or font loader. Check the fonts in your app's headers, sidebars, and other text after upgrading.

Importing the package does not fetch fonts. Configure a loader or resolver to enable them.

Font binaries ship as separate files (`assets/*.ttf` and `assets/*.otf`) fetched per requested family. Each face's `sha256:` hash is baked at packaging time (`src/manifest.generated.ts`) and CI-verified against the shipped bytes.

## Google Fonts, on demand

`@docx-editor.dev/fonts/google` includes a font catalog without bundling its font files. It fetches fonts requested by the document or its default face.

```tsx
import { googleFonts } from '@docx-editor.dev/fonts/google';
import { DocxEditor, useFonts } from '@docx-editor.dev/react';

function Editor({ bytes }: { bytes: Uint8Array }) {
  const fonts = useFonts(googleFonts());
  return <DocxEditor document={bytes} fonts={fonts} />;
}
```

The editor requests fonts on load and when edits or font selection introduce new families.

A document that uses Calibri loads Carlito, its metric-compatible substitute. The document's default face also counts as a request. Use `allow` to restrict the catalog.

Resolution checks these sources in order:

1. Your `substitute` mappings, merged over the built-in substitutions. A value is a catalog family, `{ family, match }`, or `null` to stop this source from loading its built-in substitute.
2. Packaged assets for Cambria, Century Gothic, and Segoe UI, which need no third-party request.
3. A direct match in the Google Fonts catalog.

If no source matches, the editor keeps its fallback measurement. It does not infer width-compatible substitutes from the document's PANOSE font classification. Supply your own font bytes when you need a specific face.

Google Fonts requests disclose the requested families to the content delivery network. Use `packagedFonts()` for packaged assets, or restrict remote requests with `googleFonts({ allow: ['Tinos', 'Lato'] })`. When composed after another resolver, Google Fonts skips families whose faces are already loaded. A partially loaded family still requires its remaining faces.

## Serve Google Fonts from your own server

To keep every font request on your own origin, pass a `source`. The resolver then requests `/fonts/<key>` and never the public CDN:

```ts
const fonts = useFonts(packagedFonts(), googleFonts({ source: '/fonts' }));
```

The key is the file's SHA-256 digest and its extension. `googleFontFiles()` lists every catalog file with its key, size, and hash. The resolver checks the size and digest of each file before it caches the bytes, and reports a wrong file with the code `hashMismatch`.

To fill a directory with the catalog files, run the `docx-editor-fonts` command, then serve the directory as static files:

```sh
npx -p @docx-editor.dev/fonts docx-editor-fonts mirror public/fonts
```

The `-p` flag runs the command from this package. In a project that depends on the package, you can also run `docx-editor-fonts mirror public/fonts` from a `package.json` script. The command checks each file's digest, writes atomically, and skips valid files. Add `--families Carlito,Tinos` to mirror fewer families, `--cjk` to include the Chinese, Japanese, and Korean faces, and `--check` in CI to find a mirror that is older than the package. `mirrorFonts()` and `directoryFontStore()` from `@docx-editor.dev/fonts/server/node` do the same from code.

To serve the files from a route of your own app instead, use `createFontHandler()` from `@docx-editor.dev/fonts/server`. It is a Web-standard request handler for Node.js, Bun, Deno, and edge runtimes. It downloads each file once from its pinned upstream URL, verifies it, and stores it. It does no authentication, so check the session first. This Next.js route at `app/api/fonts/[key]/route.ts` matches `googleFonts({ source: '/api/fonts' })`:

```ts
import { createFontHandler } from '@docx-editor.dev/fonts/server';
import { directoryFontStore } from '@docx-editor.dev/fonts/server/node';
import { auth } from '@/auth';

export const runtime = 'nodejs';

const fonts = createFontHandler({ store: directoryFontStore('/var/cache/fonts') });

export async function GET(request: Request): Promise<Response> {
  if (!(await auth())) return new Response(null, { status: 401 });
  return fonts(request);
}

export const HEAD = GET;
```

`directoryFontStore()` streams verified files from disk. The default memory store holds every served file after its first request: up to 98 MB for the whole catalog. For a font server on another origin, pass `cors: { origins: ['https://app.example.com'] }` and add `export const OPTIONS = (request: Request) => fonts(request);`, so that preflights reach the handler before the session check. The [fonts guide](https://www.docx-editor.dev/docs/2.x/guides/fonts) describes CORS, events, and limits.

## Maintain the catalog

The generated catalog pins each face to an immutable `google/fonts` commit and a `sha256:` hash. Family names are lookup keys, never URL fragments. The catalog requires regular, bold, italic, and bold-italic static faces that pass validation. When upstream provides only variable fonts, the catalog can pin an earlier commit with static files. The catalog holds static faces only.

Run these commands from `packages/fonts`:

```bash
# Download fonts and regenerate the catalog and hashes.
bun run google:catalog

# Download catalog faces and verify their hashes.
bun run google:verify
```

From the repository root, run `bun run check:google-catalog` to check the committed catalog offline. CI runs the same check. `bun run --filter '@docx-editor.dev/fonts' width:check` compares synthetic text measurements with font subsets embedded in reference PDF exports.

## Licenses

The packaged fonts include license texts in `licenses/`. Carlito, Liberation, Selawik, and the Noto fonts use the SIL Open Font License. Caladea uses the Apache License 2.0. TeX Gyre Adventor uses the GUST Font License. The package code uses Apache-2.0.

Noto Sans Arabic is a static instance generated with FontTools `instantiateVariableFont` at weight 400. The Arabic instance also uses width 100.

[Emoji font notices](licenses/EMOJI-NOTICES.txt) include the Twemoji attribution, ligature changes, and licenses for both downloads.

The other fallback faces are unchanged upstream binaries. `assets/sources.json` records source URLs and SHA-256 hashes.

The GUST Font License incorporates the LaTeX Project Public License 1.3c or any later version. It also requests that you rename modified fonts. Both texts ship in `licenses/`. The package identifies this license as `LicenseRef-GUST-Font-License` because GUST has no SPDX identifier.
