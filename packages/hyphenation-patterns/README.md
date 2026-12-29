<p align="center">
  <a href="https://www.docx-editor.dev/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/eigenpal/docx-editor/main/.github/assets/readme-logo-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/eigenpal/docx-editor/main/.github/assets/readme-logo-light.svg" />
      <img src="https://raw.githubusercontent.com/eigenpal/docx-editor/main/.github/assets/readme-logo-light.svg" alt="DOCX Editor by EigenPal" width="320" height="90" />
    </picture>
  </a>
</p>

# @docx-editor.dev/hyphenation-patterns

This package holds the hyphenation patterns that automatic hyphenation in `@docx-editor.dev/pro/hyphenation` uses. Each language is a separate module, so an app downloads only the languages that its documents use.

## Install

This package is private. In this repository, workspace packages and examples use it with `"@docx-editor.dev/hyphenation-patterns": "workspace:*"`. `@docx-editor.dev/pro` does not depend on it.

## Languages

| Module | Languages | License |
| --- | --- | --- |
| `@docx-editor.dev/hyphenation-patterns/da` | Danish | MIT |
| `@docx-editor.dev/hyphenation-patterns/de` | German, reformed spelling | MIT |
| `@docx-editor.dev/hyphenation-patterns/fr` | French | MIT |
| `@docx-editor.dev/hyphenation-patterns/pl` | Polish | MIT |
| `@docx-editor.dev/hyphenation-patterns/no` | Norwegian Bokmål and Nynorsk | Notice in `LICENSE.md` |
| `@docx-editor.dev/hyphenation-patterns/en` | English, American spelling | `FSFAP-no-warranty-disclaimer` |
| `@docx-editor.dev/hyphenation-patterns/en-gb` | English, British spelling | MIT |
| `@docx-editor.dev/hyphenation-patterns/es` | Spanish | MIT |

The `en-GB` loader serves British English text. The `en` loader serves all other English tags, such as `en-US` and `en-AU`. Without an `en-GB` loader, text in `en-GB` gets American hyphenation points.

## Use the patterns

Pass a loader for each language to the `patterns` option of `hyphenationModule()` or `installHyphenation()` from `@docx-editor.dev/pro/hyphenation`. The Pro package does not depend on this package. For setup, see [Automatic hyphenation](https://www.docx-editor.dev/docs/2.x/pro/hyphenation).

To use every language of this package, pass `hyphenationPatterns`. It has one loader for each language tag, and each loader imports one language on first use:

```ts
import { hyphenationModule } from '@docx-editor.dev/pro/hyphenation';
import { hyphenationPatterns } from '@docx-editor.dev/hyphenation-patterns';

const modules = [hyphenationModule({ licenseKey, patterns: hyphenationPatterns })];
```

To add languages from your own server, spread it into one object, defined once outside your components. A key that you give replaces the package language with the same tag:

```ts
import { hyphenationModule, parseHyphenDic } from '@docx-editor.dev/pro/hyphenation';
import { hyphenationPatterns } from '@docx-editor.dev/hyphenation-patterns';

const patterns = {
  ...hyphenationPatterns,
  sv: async () => parseHyphenDic(await (await fetch('/hyphenation/hyph_sv_SE.dic')).text()),
};
const modules = [hyphenationModule({ licenseKey, patterns })];
```

To pick languages, import one module for each:

```ts
const norwegian = () => import('@docx-editor.dev/hyphenation-patterns/no');
const patterns = {
  de: () => import('@docx-editor.dev/hyphenation-patterns/de'),
  en: () => import('@docx-editor.dev/hyphenation-patterns/en'),
  'en-GB': () => import('@docx-editor.dev/hyphenation-patterns/en-gb'),
  nb: norwegian,
  nn: norwegian,
  no: norwegian,
};
```

To leave out a language, pick the languages as above. Text in a language without patterns keeps its words whole.

Each module is an ES module whose default export is the pattern data. Load it with `import()`, also from CommonJS code:

```ts
const { default: german } = await import('@docx-editor.dev/hyphenation-patterns/de');
console.log(german.leftMin, german.rightMin, german.license);
```

## Build one package for each language

To install one language without the others, build a separate package for each module. In a checkout of this repository, run:

```bash
bun run --filter '@docx-editor.dev/hyphenation-patterns' pack:languages
```

The command works offline. It writes the package folders to `languages/dist/` and the tarballs to `languages/dist/tarballs/`. Git ignores both. To write only the folders, run `build:languages`.

| Package                              | Keys in `patterns`   |
| ------------------------------------ | -------------------- |
| `@docx-editor.dev/hyphenation-da`    | `da`                 |
| `@docx-editor.dev/hyphenation-de`    | `de`                 |
| `@docx-editor.dev/hyphenation-en`    | `en`                 |
| `@docx-editor.dev/hyphenation-en-gb` | `en-GB`              |
| `@docx-editor.dev/hyphenation-es`    | `es`                 |
| `@docx-editor.dev/hyphenation-fr`    | `fr`                 |
| `@docx-editor.dev/hyphenation-no`    | `nb`, `nn`, and `no` |
| `@docx-editor.dev/hyphenation-pl`    | `pl`                 |

Each package is private, has no dependencies, and uses the version of this package. Replace `2.44.0` in the example with the version in your filenames.

```bash
npm install ./docx-editor.dev-hyphenation-en-2.44.0.tgz
```

The default export is the pattern data of the language:

```ts
const patterns = { en: () => import('@docx-editor.dev/hyphenation-en') };
```

Put a key with a region in quotes. To use American and British English, install both packages:

```ts
const patterns = {
  en: () => import('@docx-editor.dev/hyphenation-en'),
  'en-GB': () => import('@docx-editor.dev/hyphenation-en-gb'),
};
```

## Licenses

The patterns are third-party data, and each language keeps the license of its source file. The EigenPal Pro License does not apply to this package. `LICENSE.md` lists the copyright, the license text, and the source of each language. Each module also holds its notice in a comment that minifiers keep.

The unchanged source files are in the [`vendor` folder](https://github.com/eigenpal/docx-editor/tree/main/packages/hyphenation-patterns/vendor) of the repository. They are not in the built package.
