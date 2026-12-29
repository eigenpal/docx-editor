// `@docx-editor.dev/hyphenation-patterns`: the vendored source files stay unchanged, the
// generated JSON files stay in step with them, each carries its copyright and license text, and
// the data module of the build keeps that notice. The built packages are checked by
// `scripts/hyphenation/check-pattern-package.mjs`.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  NOTICES_PATH,
  PATTERNS_DIR,
  noticesMarkdown,
  VENDOR_DIR,
  checkPatternData,
  convertPatternFile,
  headerLines,
  patternJson,
  patternModule,
  readPatternData,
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

test('the British English data holds every pattern and exception word of its file in order', () => {
  const data = JSON.parse(json('en-gb'));
  const lines = vendored('hyph-en-gb.tex').split('\n');
  const first = lines.findIndex((line) => line.startsWith('\\patterns{'));
  const last = lines.indexOf('}', first);
  expect(data.patterns.split(' ')).toEqual(lines.slice(first + 1, last));
  expect(data.patterns.split(' ')).toHaveLength(8527);
  expect([data.leftMin, data.rightMin]).toEqual([2, 3]);
  expect(data.exceptions.split(' ')).toEqual([
    'uni-ver-sity',
    'uni-ver-sit-ies',
    'how-ever',
    'ma-nu-script',
    'ma-nu-scripts',
    're-ci-pro-city',
    'through-out',
    'some-thing',
  ]);
});

test('the notices file is generated from the sources and the data', () => {
  const datas = sources.files.map((entry) => JSON.parse(json(entry.module)));
  expect(readFileSync(NOTICES_PATH, 'utf8')).toBe(noticesMarkdown(sources, datas));
});

test('the data and notices keep the earlier sources credited in the file headers', () => {
  const credits: Record<string, string> = {
    no: 'Rune Kleveland',
    en: 'Hyphenation Exception Log',
    'en-gb': 'Oxford University Press',
    es: 'For his patterns, (c) by Francesc Carmona',
  };
  const notices = readFileSync(NOTICES_PATH, 'utf8');
  for (const entry of sources.files) {
    const data = JSON.parse(json(entry.module));
    expect(data.source.origin).toBe(entry.origin);
    const credit = credits[entry.module];
    if (credit) {
      expect(headerLines(vendored(entry.file)).join(' ').replace(/\s+/g, ' ')).toContain(credit);
      expect(entry.origin).toContain(credit);
    }
    if (entry.origin) expect(notices).toContain(`Origin: ${entry.origin}`);
  }
});

test('a changed vendored file is refused', () => {
  const entry = sources.files[0]!;
  expect(() =>
    convertPatternFile(sources, entry, `${vendored(entry.file)}\n% changed`, parseTexPatterns)
  ).toThrow(/checksum/);
});

test('each language passes the license check with its reviewed license', () => {
  const licenses = Object.fromEntries(sources.files.map((entry) => [entry.module, entry.spdx]));
  expect(licenses).toEqual({
    de: 'MIT',
    da: 'MIT',
    no: 'LicenseRef-Norwegian-Hyphenation-Notice',
    fr: 'MIT',
    pl: 'MIT',
    en: 'FSFAP-no-warranty-disclaimer',
    'en-gb': 'MIT',
    es: 'MIT',
  });
  for (const entry of sources.files)
    expect(readPatternData(entry)).toEqual({
      source: vendored(entry.file),
      data: JSON.parse(json(entry.module)),
    });
});

test('a missing, wrong, or unknown license is refused', () => {
  const reviewed = [...new Set<string>(sources.files.map((entry) => entry.spdx))];
  for (const entry of sources.files) {
    const check = (changes: object) => () =>
      checkPatternData(
        { ...entry, ...changes },
        vendored(entry.file),
        JSON.parse(json(entry.module))
      );
    for (const spdx of [undefined, '', 'mit', 'GPL-3.0-only', 'LPPL-1.3c', 'constructor'])
      expect(check({ spdx })).toThrow('is not a reviewed license');
    // A reviewed license of another language does not match the text of this one.
    for (const spdx of reviewed.filter((other) => other !== entry.spdx))
      expect(check({ spdx })).toThrow('the license text differs from the reviewed');
    for (const license of [undefined, '', 'GPL-3.0-only', 'MITX'])
      expect(check({ license })).toThrow('does not name the reviewed license');
  }
});

test('changed license terms in a source file are refused, also with a matching checksum', () => {
  for (const entry of sources.files) {
    const check = (source: string) => () =>
      checkPatternData(
        { ...entry, sha256: sha256(source) },
        source,
        JSON.parse(json(entry.module))
      );
    const source = vendored(entry.file);
    const changed = source.replace(/free of charge|without royalty/g, 'for a fee');
    expect(changed).not.toBe(source);
    expect(check(changed)).toThrow('the license text differs from the reviewed');
    expect(check(source.replace(/text:\s*>/g, 'text:'))).toThrow('no license text');
    expect(check(source.replace(/^% copyright:.*$/m, '%'))).toThrow('no copyright line');
  }
});

test('changed notices in a JSON file are refused', () => {
  for (const entry of sources.files) {
    const data = JSON.parse(json(entry.module));
    const changes = {
      copyright: [...data.copyright, 'Copyright (C) 2000 Another Author'],
      license: 'GPL-3.0-only',
      licenseText: data.licenseText.slice(0, -1),
      notice: '',
      source: { ...data.source, sha256: '0'.repeat(64) },
    };
    for (const [field, value] of Object.entries(changes))
      for (const wrong of [value, undefined])
        expect(() =>
          checkPatternData(entry, vendored(entry.file), { ...data, [field]: wrong })
        ).toThrow(`${entry.module}.json: "${field}" differs from ${entry.file}`);
  }
});

test('a build with a refused license keeps the earlier output', () => {
  const dist = mkdtempSync(path.join(tmpdir(), 'hyphenation-dist-'));
  try {
    writeFileSync(path.join(dist, 'de.js'), 'earlier result');
    // The wrong entry is the last one, so the build accepts every other language first.
    const last = sources.files.at(-1)!;
    const refuses = (changes: object, message: string) => {
      const files = [...sources.files.slice(0, -1), { ...last, ...changes }];
      expect(() => writePatternModules(dist, { files })).toThrow(message);
      expect(readdirSync(dist)).toEqual(['de.js']);
      expect(readFileSync(path.join(dist, 'de.js'), 'utf8')).toBe('earlier result');
    };
    refuses({ spdx: undefined }, 'is not a reviewed license');
    refuses({ spdx: 'GPL-3.0-only' }, 'is not a reviewed license');
    refuses({ spdx: 'FSFAP-no-warranty-disclaimer' }, 'the license text differs');
    refuses({ license: 'GPL-3.0-only' }, 'does not name the reviewed license');
    refuses({ license: 'MIT (changed)' }, '"license" differs');
    refuses({ sha256: '0'.repeat(64) }, 'checksum differs');
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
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
      if (entry.origin) expect(comment).toContain(`Origin: ${entry.origin}`);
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
    // American English stays the default, and British English has a key of its own.
    expect(hyphenationPatterns['en-GB']).not.toBe(hyphenationPatterns.en);
    const declarations = readFileSync(path.join(dist, 'index.d.ts'), 'utf8');
    expect(declarations).toContain('export declare const hyphenationPatterns');
    expect(declarations).toContain('  en: HyphenationPatternsLoader;');
    expect(declarations).toContain("  'en-GB': HyphenationPatternsLoader;");
    // Both generated files parse, with the quoted key.
    const transpiler = new Bun.Transpiler({ loader: 'ts' });
    for (const text of [index, declarations]) expect(() => transpiler.scan(text)).not.toThrow();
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
  expect(data).not.toHaveProperty('publishConfig');
  expect(changesets.fixed.flat()).not.toContain(data.name);
});
