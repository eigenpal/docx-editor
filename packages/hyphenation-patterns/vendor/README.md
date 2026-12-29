# Hyphenation pattern sources

The pattern files of `@docx-editor.dev/hyphenation-patterns`, each unchanged from the repository and commit of its entry in `sources.json`. They are third-party data under their own licenses, stated in each file header and in `sources.json`.

These files are not in the built package. `scripts/hyphenation/generate-patterns.mjs` converts them to `src/*.json` and writes `LICENSE.md`. The package build writes one module per language to `dist/`.

## Add or update a file

1. Use only a file whose license lets the converted data ship with its notice, such as MIT. Do not add a file whose only license is a copyleft license or the LaTeX Project Public License.
2. Add or change its entry in `sources.json`: repository, commit, path, file, SHA-256 checksum, license, and SPDX license expression (`spdx`). Name the module with a language, such as `en`, or a language and a region, such as `en-gb`. List the keys that it serves in `subtags`, such as `en` or `en-GB`. For a new file, add the header line before its license text to `LICENSE_ANCHORS` in `scripts/hyphenation/pattern-source.mjs`. For a new license, review the complete text, and then add it to `REVIEWED_LICENSES` in the same file.
3. Run `bun scripts/hyphenation/generate-patterns.mjs --fetch`. It refuses a file whose checksum differs from `sources.json`.
4. Add the module to `exports` in `package.json`, and to the license field and the table in `README.md`.
5. Run the package build. `scripts/hyphenation/pattern-build.mjs` adds the language to the `hyphenationPatterns` export. `scripts/hyphenation/language-packages.mjs` writes the separate package of the language. Add tests for the language.

## License check

The package build and the build of the separate language packages check every language before they replace a file. They stop in each of these cases:

- The checksum of a vendored file differs from `sources.json`.
- The `spdx` value is missing or is not in `REVIEWED_LICENSES`.
- The license text in the file header differs from the reviewed text of that license. The check ignores differences in line breaks, spaces, and the style of double quotes.
- The `license` value does not name that license.
- The copyright, the license, or the source in `src/*.json` differs from the vendored file and its entry.
