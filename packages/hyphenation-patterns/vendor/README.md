# Hyphenation pattern sources

The pattern files of `@docx-editor.dev/hyphenation-patterns`, each unchanged from the repository and commit of its entry in `sources.json`. They are third-party data under their own licenses, stated in each file header and in `sources.json`.

These files are not in the npm package. `scripts/hyphenation/generate-patterns.mjs` converts them to `src/*.json` and writes `LICENSE.md`. The package build writes one module per language to `dist/`.

## Add or update a file

1. Use only a file whose license lets the converted data ship with its notice, such as MIT. Do not add a file whose only license is a copyleft license or the LaTeX Project Public License.
2. Add or change its entry in `sources.json`: repository, commit, path, file, SHA-256 checksum, and license. For a new file, add its license anchor to `NOTICES` in `scripts/hyphenation/pattern-source.mjs`.
3. Run `bun scripts/hyphenation/generate-patterns.mjs --fetch`. It refuses a file whose checksum differs from `sources.json`.
4. Add the module to `exports` in `package.json`, and to the license field and the table in `README.md`.
5. Add the language to `LOADERS` and `PATTERNS_OF_LANGUAGE` in `packages/pro/src/hyphenation/languages.ts`, with tests.
