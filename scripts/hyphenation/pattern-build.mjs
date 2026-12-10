// The build step of the hyphenation pattern data: one ES module per language in
// `dist/hyphenation/patterns/`, each with its copyright and license text in a legal comment.
// `packages/pro/tsup.config.ts` calls it after esbuild, and `pattern-source.mjs` holds the format.

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PATTERNS_DIR, patternModule, readSources } from './pattern-source.mjs';

/** The folder of the pattern modules, relative to `dist/`. */
export const PATTERN_MODULE_DIR = 'hyphenation/patterns';

/**
 * Write each generated JSON file of `sources.json` as a data module below `distUrl`. Throws when
 * a JSON file is missing, or when the patterns folder holds a JSON file that `sources.json` does
 * not list: every shipped language must have a vendored source and a notice.
 */
export function writePatternModules(distUrl) {
  const sources = readSources();
  const listed = new Set(sources.files.map((entry) => `${entry.module}.json`));
  for (const name of readdirSync(PATTERNS_DIR))
    if (name.endsWith('.json') && !listed.has(name))
      throw new Error(`${name}: not listed in packages/pro/vendor/hyphenation/sources.json`);
  const out = path.join(fileURLToPath(distUrl), PATTERN_MODULE_DIR);
  mkdirSync(out, { recursive: true });
  for (const entry of sources.files) {
    const data = JSON.parse(readFileSync(path.join(PATTERNS_DIR, `${entry.module}.json`), 'utf8'));
    if (data.source?.sha256 !== entry.sha256)
      throw new Error(`${entry.module}.json: stale; run scripts/hyphenation/generate-patterns.mjs`);
    writeFileSync(path.join(out, `${entry.module}.js`), patternModule(data));
  }
}
