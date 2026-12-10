# Hyphenation pattern sources

This folder holds the hyphenation pattern files that `@docx-editor.dev/pro/hyphenation` uses. Each file is unchanged from the hyph-utf8 collection at the commit in `sources.json`:

- Repository: https://github.com/hyphenation/tex-hyphen
- Commit: `5684c0f51c0b81133db2efbe60a408b4155a3ff5`
- Folder: `hyph-utf8/tex/generic/hyph-utf8/patterns/tex`

The pattern files are third-party data. The EigenPal Pro License does not apply to them. Each file states its copyright and license in its own header:

| File | Language | License |
| --- | --- | --- |
| `hyph-de-1996.tex` | German, reformed spelling | MIT |
| `hyph-da.tex` | Danish | MIT or LPPL 1.3 or later. This project uses MIT. |
| `hyph-no.tex` | Norwegian | All-permissive: copying and distribution, with or without modification, provided the copyright notice and the notice are preserved |

## How the package uses these files

The files are not in the npm package. `scripts/hyphenation/generate-patterns.mjs` converts each file to `packages/pro/src/hyphenation/patterns/<language>.json`. The conversion removes the comments and the TeX commands. It keeps the patterns, the exception words, and the minimum letter counts unchanged. Each JSON file holds the copyright, the license text of its source file verbatim, and a link to the source file here and upstream.

The build writes each JSON file once to `dist/hyphenation/patterns/<language>.js`, with the copyright and the license text in a legal comment. `packages/pro/licenses/hyphenation.md` in the package collects all notices.

## Update or add a file

1. Add a language only when its file has a permissive license, such as MIT, that lets the converted data ship in the Pro package. Do not add a file whose only license is a copyleft license or the LaTeX Project Public License.
2. Add or change the entry in `sources.json` on purpose: the commit, the file, its SHA-256 checksum, and the license that this project uses it under. Add the license anchor of a new file to `NOTICES` in `scripts/hyphenation/pattern-source.mjs`.
3. Run `bun scripts/hyphenation/generate-patterns.mjs --fetch` to download the files at the commit in `sources.json`. The script refuses a file whose checksum differs from `sources.json`.
4. Run `bun scripts/hyphenation/generate-patterns.mjs`. It writes the JSON files and `packages/pro/licenses/hyphenation.md`.
5. Add the language to `LOADERS` and `PATTERNS_OF_LANGUAGE` in `packages/pro/src/hyphenation/languages.ts`, with tests.
