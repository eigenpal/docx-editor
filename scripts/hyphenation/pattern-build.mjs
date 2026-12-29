// The build step of `@docx-editor.dev/hyphenation-patterns`: one ES module per language in
// `dist/`, each with its copyright and license text in a legal comment, and its declarations.
// `packages/hyphenation-patterns/scripts/build.mjs` calls it, and `pattern-source.mjs` holds the
// format.

import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  PACKAGE_DIR,
  PATTERNS_DIR,
  checkModuleName,
  patternKey,
  patternModule,
  readPatternData,
  readSources,
} from './pattern-source.mjs';

/** The declarations of the data shape, shared by every language. */
export const TYPES = `/**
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
    /** Earlier work credited by the source file. */
    readonly origin?: string;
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

/** The declaration of the default export of one data module. */
export const patternsDeclaration = (entry) => `/**
 * ${entry.language} hyphenation patterns, from \`${entry.file}\`. License: ${entry.license}.
 *
 * @public
 */
declare const patterns: HyphenationPatterns;
export default patterns;
`;

const declaration = (entry) => `import type { HyphenationPatterns } from './types.js';

export type { HyphenationPatterns };

${patternsDeclaration(entry)}`;

/**
 * Every key of `sources.json`, with the module that serves it: a primary language subtag, such as
 * `en`, or a language with a region, such as `en-GB`. `w:lang` names a language with such a tag
 * (ECMA-376 Part 1, 17.3.2.20, `CT_Language`, and 22.9.2.6, `ST_Lang`).
 */
function subtagsOf(sources) {
  const seen = new Map();
  for (const entry of sources.files) {
    checkModuleName(entry.module);
    if (!Array.isArray(entry.subtags) || entry.subtags.length === 0)
      throw new Error(`${entry.file}: sources.json needs the language keys in "subtags"`);
    for (const subtag of entry.subtags) {
      if (!/^[a-z]{2,3}(-[A-Z]{2})?$/.test(subtag))
        throw new Error(`${entry.file}: invalid subtag ${subtag}`);
      if (seen.has(subtag)) throw new Error(`${entry.file}: subtag ${subtag} is listed twice`);
      seen.set(subtag, entry.module);
    }
  }
  return seen;
}

/** The name of the loader of a module in `dist/index.js`, such as `enGbPatterns` for `en-gb`. */
const loaderName = (module) =>
  `${module.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())}Patterns`;

/**
 * `dist/index.js`: one loader for each subtag, for the `patterns` option of the hyphenation
 * module. Subtags of one module share one loader, so the engine loads that module once. It holds
 * no pattern data: each loader imports its data module on first use.
 */
function indexModule(sources) {
  const subtags = subtagsOf(sources);
  const lines = [
    '// The hyphenation patterns of every language in this package, as loaders for the `patterns`',
    '// option of `hyphenationModule()` and `installHyphenation()` from',
    '// `@docx-editor.dev/pro/hyphenation`. Each loader imports one data module on first use.',
    ...sources.files.map(
      (entry) => `const ${loaderName(entry.module)} = () => import('./${entry.module}.js');`
    ),
    'export const hyphenationPatterns = Object.freeze({',
    ...[...subtags].map(([subtag, module]) => `  ${patternKey(subtag)}: ${loaderName(module)},`),
    '});',
    '',
  ];
  return lines.join('\n');
}

/** `dist/index.d.ts`: the declarations of `dist/index.js`. */
function indexDeclaration(sources) {
  const subtags = [...subtagsOf(sources).keys()];
  return `import type { HyphenationPatterns } from './types.js';

export type { HyphenationPatterns };

/**
 * Loads the patterns of one language as a module whose default export is the data.
 *
 * @public
 */
export type HyphenationPatternsLoader = () => Promise<{ readonly default: HyphenationPatterns }>;

/**
 * One loader for each language tag of this package: ${subtags.map((s) => `\`${s}\``).join(', ')}.
 * Pass it as the \`patterns\` option of \`hyphenationModule()\` or \`installHyphenation()\`, or
 * spread it into an object with your own languages. Each loader imports one language on first use.
 *
 * @public
 */
export declare const hyphenationPatterns: Readonly<{
${subtags.map((s) => `  ${patternKey(s)}: HyphenationPatternsLoader;`).join('\n')}
}>;
`;
}

/**
 * Write each generated JSON file of `sources.json` as a data module, with its declarations, to
 * `out`, by default `packages/hyphenation-patterns/dist/`. The folder is emptied first.
 *
 * Throws when a JSON file is missing or stale, when a license is not a reviewed license, or when
 * `src/` holds a JSON file that `sources.json` does not list: every shipped language must have a
 * vendored source and a notice. Throws also when the export map of the package does not list
 * exactly the languages of `sources.json`. All checks run before the first change to `out`.
 */
export function writePatternModules(out = path.join(PACKAGE_DIR, 'dist'), sources = readSources()) {
  const listed = new Set(sources.files.map((entry) => `${entry.module}.json`));
  for (const name of readdirSync(PATTERNS_DIR))
    if (name.endsWith('.json') && !listed.has(name))
      throw new Error(`src/${name}: not listed in vendor/sources.json`);
  const manifest = JSON.parse(readFileSync(path.join(PACKAGE_DIR, 'package.json'), 'utf8'));
  const exported = Object.keys(manifest.exports)
    .filter((key) => key !== './package.json')
    .sort();
  const expected = ['.', ...sources.files.map((entry) => `./${entry.module}`)].sort();
  if (exported.join() !== expected.join())
    throw new Error(`package.json exports ${exported} differ from vendor/sources.json ${expected}`);

  const texts = {
    'types.d.ts': TYPES,
    'index.js': indexModule(sources),
    'index.d.ts': indexDeclaration(sources),
  };
  for (const entry of sources.files) {
    texts[`${entry.module}.js`] = patternModule(readPatternData(entry).data);
    texts[`${entry.module}.d.ts`] = declaration(entry);
  }

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  for (const [name, text] of Object.entries(texts)) writeFileSync(path.join(out, name), text);
  return sources.files.map((entry) => entry.module);
}
