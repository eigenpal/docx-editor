// `@docx-editor.dev/hyphenation-patterns`: the vendored source files stay unchanged, the
// generated JSON files stay in step with them, each carries its copyright and license text, and
// the data module of the build keeps that notice. The built packages are checked by
// `scripts/hyphenation/check-pattern-package.mjs`.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  NOTICES_PATH,
  PATTERNS_DIR,
  noticesMarkdown,
  VENDOR_DIR,
  convertPatternFile,
  patternJson,
  patternModule,
  readSources,
  sha256,
} from '../hyphenation/pattern-source.mjs';
import { parseTexPatterns } from '../../packages/pro/src/hyphenation/pattern-formats.ts';
import { writePatternModules } from '../hyphenation/pattern-build.mjs';
import { THIRD_PARTY_MARKER } from '../license-banner.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const sources = readSources();
const vendored = (file: string) => readFileSync(path.join(VENDOR_DIR, file), 'utf8');
const json = (module: string) => readFileSync(path.join(PATTERNS_DIR, `${module}.json`), 'utf8');

test('each vendored file is unchanged from the pinned upstream commit', () => {
  for (const entry of sources.files) {
    expect(entry.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(sha256(vendored(entry.file))).toBe(entry.sha256);
  }
  // Every vendored pattern file is listed, and every listed file is there.
  const files = readdirSync(VENDOR_DIR).filter((name) => name.endsWith('.tex'));
  expect(files.sort()).toEqual(sources.files.map((entry) => entry.file).sort());
});

test('each JSON file is the conversion of its vendored file', () => {
  for (const entry of sources.files)
    expect(JSON.parse(json(entry.module))).toEqual(
      JSON.parse(
        patternJson(convertPatternFile(sources, entry, vendored(entry.file), parseTexPatterns))
      )
    );
  // The patterns folder holds the generated JSON files only.
  expect(readdirSync(PATTERNS_DIR).sort()).toEqual(
    sources.files.map((entry) => `${entry.module}.json`).sort()
  );
});

test('the notices file is generated from the sources and the data', () => {
  const datas = sources.files.map((entry) => JSON.parse(json(entry.module)));
  expect(readFileSync(NOTICES_PATH, 'utf8')).toBe(noticesMarkdown(sources, datas));
});

test('a changed vendored file is refused', () => {
  const entry = sources.files[0]!;
  expect(() =>
    convertPatternFile(sources, entry, `${vendored(entry.file)}\n% changed`, parseTexPatterns)
  ).toThrow(/checksum/);
});

test('each JSON file holds the copyright and the license text of its source verbatim', () => {
  for (const entry of sources.files) {
    const data = JSON.parse(json(entry.module));
    const source = vendored(entry.file);
    for (const line of [...data.copyright, ...data.licenseText.filter(Boolean)])
      expect(source).toContain(line);
    expect(data.license).toBe(entry.license);
    expect(data.notice).toBe(THIRD_PARTY_MARKER);
    expect(data.source.sha256).toBe(entry.sha256);
    expect(data.source.upstream).toContain(`/blob/${entry.commit}/`);
    expect(data.source.repository).toEndWith(`/packages/hyphenation-patterns/vendor/${entry.file}`);
  }
});

test('the data module keeps the notice in a legal comment and exports the same data', async () => {
  const dist = mkdtempSync(path.join(tmpdir(), 'hyphenation-dist-'));
  try {
    expect(writePatternModules(dist)).toEqual(sources.files.map((entry) => entry.module));
    for (const entry of sources.files) {
      const file = path.join(dist, `${entry.module}.js`);
      expect(readFileSync(path.join(dist, `${entry.module}.d.ts`), 'utf8')).toContain(
        'export default patterns;'
      );
      const module = readFileSync(file, 'utf8');
      expect(module).toBe(patternModule(JSON.parse(json(entry.module))));
      // A `/*!` comment is a legal comment: a minifier in the host build keeps it.
      expect(module.startsWith('/*!\n')).toBe(true);
      const comment = module.slice(0, module.indexOf('*/'));
      const data = JSON.parse(json(entry.module));
      for (const line of [...data.copyright, ...data.licenseText.filter(Boolean)])
        expect(comment).toContain(line);
      expect(comment).toContain(THIRD_PARTY_MARKER);
      expect(comment).not.toContain('Eigenpal, Inc.');
      const loaded = (await import(pathToFileURL(file).href)).default;
      expect(loaded.patterns).toBe(data.patterns);
      expect(loaded.leftMin).toBe(data.leftMin);
    }
    // The index holds no pattern data, and its loaders serve each subtag of `sources.json`.
    const index = readFileSync(path.join(dist, 'index.js'), 'utf8');
    expect(index).not.toContain('"patterns"');
    const { hyphenationPatterns } = await import(pathToFileURL(path.join(dist, 'index.js')).href);
    expect(Object.isFrozen(hyphenationPatterns)).toBe(true);
    expect(Object.keys(hyphenationPatterns).sort()).toEqual(
      sources.files.flatMap((entry) => entry.subtags).sort()
    );
    for (const entry of sources.files) {
      const data = JSON.parse(json(entry.module));
      for (const subtag of entry.subtags) {
        expect(hyphenationPatterns[subtag]).toBe(hyphenationPatterns[entry.subtags[0]]);
        expect((await hyphenationPatterns[subtag]()).default.patterns).toBe(data.patterns);
      }
    }
    expect(readFileSync(path.join(dist, 'index.d.ts'), 'utf8')).toContain(
      'export declare const hyphenationPatterns'
    );
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
});

test('the data package exports one module per language and ships its notices', () => {
  const manifest = JSON.parse(
    readFileSync(path.join(ROOT, 'packages/hyphenation-patterns/package.json'), 'utf8')
  );
  expect(Object.keys(manifest.exports).sort()).toEqual(
    ['.', ...sources.files.map((entry) => `./${entry.module}`), './package.json'].sort()
  );
  expect(manifest.files).toContain('LICENSE.md');
  expect(manifest.files).toContain('dist');
  expect(manifest.files.some((entry: string) => /^(vendor|src)/.test(entry))).toBe(false);
  expect(manifest.license).not.toContain('EigenPal');
  const notices = readFileSync(NOTICES_PATH, 'utf8');
  for (const entry of sources.files) {
    const data = JSON.parse(json(entry.module));
    expect(notices).toContain(entry.file);
    expect(notices).toContain(data.source.upstream);
    for (const line of [...data.copyright, ...data.licenseText.filter(Boolean)])
      expect(notices).toContain(line);
  }
});

test('the Pro package holds no pattern data and does not depend on the data package', () => {
  const pro = JSON.parse(readFileSync(path.join(ROOT, 'packages/pro/package.json'), 'utf8'));
  const data = JSON.parse(
    readFileSync(path.join(ROOT, 'packages/hyphenation-patterns/package.json'), 'utf8')
  );
  // The host passes the patterns; the Pro package installs without the data package.
  expect(pro.dependencies?.[data.name]).toBeUndefined();
  expect(pro.peerDependencies?.[data.name]).toBeUndefined();
  expect(pro.devDependencies[data.name]).toBe('workspace:*');
  expect(pro.files).not.toContain('vendor');
  expect(readdirSync(path.join(ROOT, 'packages/pro/src/hyphenation'))).not.toContain('patterns');
});

test('the data package is held back from publishing', () => {
  const data = JSON.parse(
    readFileSync(path.join(ROOT, 'packages/hyphenation-patterns/package.json'), 'utf8')
  );
  const changesets = JSON.parse(readFileSync(path.join(ROOT, '.changeset/config.json'), 'utf8'));
  expect(data.private).toBe(true);
  expect(changesets.fixed.flat()).not.toContain(data.name);
});
