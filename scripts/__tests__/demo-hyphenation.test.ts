// The React and Vue demos share one set of hyphenation loaders. These checks keep the loaders
// equal to the languages of the pattern package, and make sure that both Vite configs resolve
// every loader to a source file. A specifier that an alias misses falls back to `dist/`, which a
// clean checkout does not have.
//
// The checks read the Vite configs as text: the React config sends a network request when it runs.

import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEMO_HYPHENATION_PATTERNS } from '../../examples/shared/demo-hyphenation';

const root = join(import.meta.dir, '..', '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');

const PACKAGE = '@docx-editor.dev/hyphenation-patterns';
const languages: { module: string; subtags: string[] }[] = JSON.parse(
  read('packages/hyphenation-patterns/vendor/sources.json')
).files;

/** The replacement that the source alias of one Vite config gives `specifier`. */
function resolveWith(config: string, specifier: string): string {
  const rule = read(config).match(
    /find: \/(\^@docx-editor\\\.dev\\\/hyphenation-patterns.*)\/,\s*replacement: `\$\{path\.join\(monorepoRoot, '([^']+)'\)\}([^`]+)`/
  );
  if (!rule) throw new Error(`${config}: no source alias for ${PACKAGE}`);
  return specifier.replace(new RegExp(rule[1]!), `${rule[2]}${rule[3]}`);
}

describe('demo hyphenation patterns', () => {
  test('has one loader for each language tag of the pattern package', () => {
    const tags = languages.flatMap((language) => language.subtags);
    expect(Object.keys(DEMO_HYPHENATION_PATTERNS).sort()).toEqual(tags.sort());
  });

  test('imports the matching module for each language tag', () => {
    const source = read('examples/shared/demo-hyphenation.ts');
    const imported = [...source.matchAll(/^ {2}'?([\w-]+)'?: \(\) => import\('([^']+)'\),$/gm)].map(
      ([, tag, specifier]) => [tag, specifier]
    );
    const expected = languages
      .filter((language) => language.module !== 'no')
      .flatMap(({ module, subtags }) => subtags.map((tag) => [tag, `${PACKAGE}/${module}`]));
    expect(imported.sort()).toEqual(expected.sort());
    expect(source).toContain(`const norwegian = () => import('${PACKAGE}/no');`);
  });

  test('shares one loader between the Norwegian tags', () => {
    const { nb, nn, no } = DEMO_HYPHENATION_PATTERNS;
    expect(nb).toBe(no);
    expect(nn).toBe(no);
  });

  test.each(['examples/vite/vite.config.ts', 'examples/vue/vite.config.ts'])(
    '%s resolves every language to its source file',
    (config) => {
      for (const { module } of languages) {
        const file = resolveWith(config, `${PACKAGE}/${module}`);
        expect(file).toBe(`packages/hyphenation-patterns/src/${module}.json`);
        expect(existsSync(join(root, file))).toBe(true);
      }
    }
  );
});
