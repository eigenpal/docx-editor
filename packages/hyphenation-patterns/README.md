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

## Use the patterns

Pass a loader for each language to the `patterns` option of `hyphenationModule()` or `installHyphenation()` from `@docx-editor.dev/pro/hyphenation`. The Pro package does not depend on this package. For setup, see [Automatic hyphenation](https://www.docx-editor.dev/docs/2.x/pro/hyphenation).

To use every language of this package, pass `hyphenationPatterns`. It has one loader for each primary language subtag, and each loader imports one language on first use:

```ts
import { hyphenationModule } from '@docx-editor.dev/pro/hyphenation';
import { hyphenationPatterns } from '@docx-editor.dev/hyphenation-patterns';

const modules = [hyphenationModule({ licenseKey, patterns: hyphenationPatterns })];
```

To add languages from your own server, spread it into one object, defined once outside your components. A key that you give replaces the package language with the same subtag:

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
  nb: norwegian,
  nn: norwegian,
  no: norwegian,
};
```

Each module is an ES module whose default export is the pattern data. Load it with `import()`, also from CommonJS code:

```ts
const { default: german } = await import('@docx-editor.dev/hyphenation-patterns/de');
console.log(german.leftMin, german.rightMin, german.license);
```

## Licenses

The patterns are third-party data, and each language keeps the license of its source file. The EigenPal Pro License does not apply to this package. `LICENSE.md` lists the copyright, the license text, and the source of each language. Each module also holds its notice in a comment that minifiers keep.

The unchanged source files are in the [`vendor` folder](https://github.com/eigenpal/docx-editor/tree/main/packages/hyphenation-patterns/vendor) of the repository. They are not in the built package.
