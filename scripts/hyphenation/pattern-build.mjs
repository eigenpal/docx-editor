// The build step of `@docx-editor.dev/hyphenation-patterns`: one ES module per language in
// `dist/`, each with its copyright and license text in a legal comment, and its declarations.
// `packages/hyphenation-patterns/scripts/build.mjs` calls it, and `pattern-source.mjs` holds the
// format.

import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PACKAGE_DIR, PATTERNS_DIR, patternModule, readSources } from './pattern-source.mjs';

/** The declarations of the data shape, shared by every language. */
const TYPES = `/**
 * The hyphenation patterns of one language, with the notices of their source file.
 *
 * @public
 */
export interface HyphenationPatterns {
  /** The title of the source file. */
  readonly title: string;
  /** The copyright lines of the source file, verbatim. */
  readonly copyright: readonly string[];
  /** The license under which this package distributes the patterns. */
  readonly license: string;
  /** The license text of the source file, verbatim, one line for each item. */
  readonly licenseText: readonly string[];
  /** States that the EigenPal Pro License does not apply to the data. */
  readonly notice: string;
  /** The source file, its checksum, and where to find it. */
  readonly source: {
    readonly file: string;
    readonly sha256: string;
    readonly repository: string;
    readonly upstream: string;
  };
  /** What the conversion changed. */
  readonly conversion: string;
  /** The smallest number of letters before a hyphen. */
  readonly leftMin: number;
  /** The smallest number of letters after a hyphen. */
  readonly rightMin: number;
  /** The patterns, separated by spaces. */
  readonly patterns: string;
  /** The exception words with their hyphens, separated by spaces. */
  readonly exceptions: string;
}
`;

const declaration = (entry) => `import type { HyphenationPatterns } from './types.js';

export type { HyphenationPatterns };

/**
 * ${entry.language} hyphenation patterns, from \`${entry.file}\`. License: ${entry.license}.
 *
 * @public
 */
declare const patterns: HyphenationPatterns;
export default patterns;
`;

/**
 * Write each generated JSON file of `sources.json` as a data module, with its declarations, to
 * `out`, by default `packages/hyphenation-patterns/dist/`. The folder is emptied first.
 *
 * Throws when a JSON file is missing or stale, or when `src/` holds a JSON file that
 * `sources.json` does not list: every shipped language must have a vendored source and a notice.
 * Throws also when the export map of the package does not list exactly the languages of
 * `sources.json`.
 */
export function writePatternModules(out = path.join(PACKAGE_DIR, 'dist')) {
  const sources = readSources();
  const listed = new Set(sources.files.map((entry) => `${entry.module}.json`));
  for (const name of readdirSync(PATTERNS_DIR))
    if (name.endsWith('.json') && !listed.has(name))
      throw new Error(`src/${name}: not listed in vendor/sources.json`);
  const manifest = JSON.parse(readFileSync(path.join(PACKAGE_DIR, 'package.json'), 'utf8'));
  const exported = Object.keys(manifest.exports)
    .filter((key) => key !== './package.json')
    .sort();
  const expected = sources.files.map((entry) => `./${entry.module}`).sort();
  if (exported.join() !== expected.join())
    throw new Error(`package.json exports ${exported} differ from vendor/sources.json ${expected}`);

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, 'types.d.ts'), TYPES);
  for (const entry of sources.files) {
    const data = JSON.parse(readFileSync(path.join(PATTERNS_DIR, `${entry.module}.json`), 'utf8'));
    if (data.source?.sha256 !== entry.sha256)
      throw new Error(`${entry.module}.json: stale; run scripts/hyphenation/generate-patterns.mjs`);
    writeFileSync(path.join(out, `${entry.module}.js`), patternModule(data));
    writeFileSync(path.join(out, `${entry.module}.d.ts`), declaration(entry));
  }
  return sources.files.map((entry) => entry.module);
}
