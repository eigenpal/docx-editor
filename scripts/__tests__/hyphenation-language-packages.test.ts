// One package for each hyphenation language, from `scripts/hyphenation/language-packages.mjs`:
// each packs alone, imports alone, carries only its own data and notices, and hyphenates text
// whose `w:lang` (ECMA-376 Part 1, 17.3.2.20, `CT_Language`) names its language.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  manifestOf,
  packLanguagePackages,
  writeLanguagePackages,
} from '../hyphenation/language-packages.mjs';
import {
  PACKAGE_DIR,
  PATTERNS_DIR,
  VENDOR_DIR,
  headerLines,
  patternKey,
  readSources,
} from '../hyphenation/pattern-source.mjs';
import { createHyphenator } from '../../packages/pro/src/hyphenation/liang-hyphenator.ts';

const FILES = [
  'LICENSE.md',
  'README.md',
  'THIRD_PARTY_NOTICES.md',
  'index.d.ts',
  'index.js',
  'package.json',
];
const sources = readSources();
const base = JSON.parse(readFileSync(path.join(PACKAGE_DIR, 'package.json'), 'utf8'));
const dataOf = (module: string) =>
  JSON.parse(readFileSync(path.join(PATTERNS_DIR, `${module}.json`), 'utf8'));
/** A run of patterns from the middle of the data, which no other language holds. */
const probeOf = (module: string) => {
  const patterns: string[] = dataOf(module).patterns.split(' ');
  return patterns.slice(patterns.length >> 1, (patterns.length >> 1) + 12).join(' ');
};

// Git ignores `packages/*/.test-dist-*/`, so the test never writes outside the checkout.
let work = '';
let packages: ReturnType<typeof packLanguagePackages> = [];
const installed = (name: string, file: string) => path.join(work, 'node_modules', name, file);

/** Files that the build does not own. npm packs a `COPYING` file that is in a package folder. */
const UNRELATED = ['notes.txt', '.npm-cache/keep.txt', 'en/COPYING', 'tarballs/other.tgz'];
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const read = (file: string) => readFileSync(file, 'utf8');
/** The temporary folders that a build left in `out`. */
const leftovers = (out: string) => readdirSync(out).filter((name) => name.startsWith('.build-'));

beforeAll(() => {
  work = mkdtempSync(path.join(PACKAGE_DIR, '.test-dist-'));
  for (const file of UNRELATED) write(path.join(work, 'out', file), file);
  packages = packLanguagePackages(path.join(work, 'out'));
  for (const { manifest, tarball } of packages) {
    const target = installed(manifest.name, '');
    mkdirSync(target, { recursive: true });
    execFileSync('tar', ['-xzf', tarball!, '-C', target, '--strip-components=1']);
  }
}, 120_000);
afterAll(() => {
  if (work) rmSync(work, { recursive: true, force: true });
});

test('each language has one package that depends on nothing', () => {
  expect(packages.map((item) => item.manifest.name)).toEqual(
    sources.files.map((entry: { module: string }) => `@docx-editor.dev/hyphenation-${entry.module}`)
  );
  for (const { entry, manifest, files } of packages) {
    expect([...files!].sort()).toEqual(FILES);
    const packed = JSON.parse(readFileSync(installed(manifest.name, 'package.json'), 'utf8'));
    expect(packed).toEqual(manifest);
    expect(packed.version).toBe(base.version);
    expect(packed.private).toBe(true);
    expect(packed).not.toHaveProperty('publishConfig');
    expect(packed.license).toBe(entry.spdx);
    for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies', 'scripts'])
      expect(packed[field]).toBeUndefined();
  }
  // The package with every language names each license once.
  expect(base.license.split(' AND ').sort()).toEqual(
    [...new Set(sources.files.map((entry: { spdx: string }) => entry.spdx))].sort()
  );
});

test('each package stays private, also when the package with every language is public', () => {
  const publicBase = { ...base, private: false, publishConfig: { access: 'public' } };
  for (const entry of sources.files) {
    const manifest = manifestOf(entry, publicBase);
    expect(manifest.private).toBe(true);
    expect(manifest).not.toHaveProperty('publishConfig');
  }
});

test('each package imports by name and exports its pattern data', () => {
  const names = packages.map((item) => item.manifest.name);
  const output = execFileSync(
    'node',
    [
      '--input-type=module',
      '-e',
      `const all = {};
       for (const name of ${JSON.stringify(names)}) all[name] = { ...(await import(name)) };
       console.log(JSON.stringify(all));`,
    ],
    { cwd: work, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
  );
  const loaded = JSON.parse(output);
  for (const { entry, manifest } of packages)
    expect(loaded[manifest.name]).toEqual({ default: dataOf(entry.module) });
});

test('each package keeps the notices of its source and holds no other language', () => {
  for (const { entry, manifest } of packages) {
    const text = (file: string) => readFileSync(installed(manifest.name, file), 'utf8');
    const data = dataOf(entry.module);
    const legal = text('index.js').split('*/')[0]!;
    for (const line of [...data.copyright, ...data.licenseText.filter(Boolean)]) {
      expect(legal).toContain(line);
      expect(text('LICENSE.md')).toContain(line);
      expect(text('THIRD_PARTY_NOTICES.md')).toContain(line);
    }
    if (entry.origin)
      for (const file of ['LICENSE.md', 'THIRD_PARTY_NOTICES.md'])
        expect(text(file)).toContain(`Origin: ${entry.origin}`);
    expect(legal).toContain(`${manifest.name}/LICENSE.md`);
    const notices = text('THIRD_PARTY_NOTICES.md');
    expect(notices).toContain(data.source.upstream);
    expect(notices).toContain(entry.sha256);
    const source = readFileSync(path.join(VENDOR_DIR, entry.file), 'utf8');
    expect(notices).toContain(headerLines(source).join('\n'));
    // The declarations stand alone.
    expect(text('index.d.ts')).not.toContain('import');
    expect(text('index.d.ts')).toContain('export default patterns;');
    // The README shows a loader for each subtag, so Norwegian has `nb`, `nn`, and `no`. The
    // example is valid code, also for a key with a region.
    const example = text('README.md').match(/^const patterns = (\{.*\});$/m)![1]!;
    const keys = Object.keys(new Function('load', `return ${example}`)(() => {}));
    expect(keys).toEqual(entry.subtags);
    for (const subtag of entry.subtags) expect(example).toContain(`${patternKey(subtag)}: load`);
    for (const other of packages) {
      const holds = text('index.js').includes(probeOf(other.entry.module));
      expect(holds).toBe(other === packages.find((item) => item.entry === entry));
      if (other.entry === entry) continue;
      for (const file of FILES) expect(text(file)).not.toContain(other.entry.file);
    }
  }
});

test('the build is repeatable and stays out of the package with every language', () => {
  const again = writeLanguagePackages(path.join(work, 'again'));
  for (const { directory, manifest } of again) {
    expect(readdirSync(directory).sort()).toEqual(FILES);
    for (const file of FILES)
      expect(readFileSync(path.join(directory, file), 'utf8')).toBe(
        readFileSync(installed(manifest.name, file), 'utf8')
      );
  }
  expect(base.files).toEqual(['dist', 'LICENSE.md', 'README.md', 'THIRD_PARTY_NOTICES.md']);
});

test('a second build in the same folder replaces its own files and keeps all others', () => {
  const out = path.join(work, 'out');
  const before = packages.map(({ tarball }) => readFileSync(tarball!));
  write(path.join(out, 'en/index.js'), 'stale');
  write(packages[0]!.tarball!, 'stale');
  const again = packLanguagePackages(out);
  expect(again).toEqual(packages);
  again.forEach(({ directory, manifest, tarball }, index) => {
    expect(readFileSync(tarball!).equals(before[index]!)).toBe(true);
    for (const file of FILES)
      expect(read(path.join(directory, file))).toBe(read(installed(manifest.name, file)));
  });
  for (const file of UNRELATED) expect(read(path.join(out, file))).toBe(file);
  // npm used a cache in a new folder, and the build removed that folder only.
  expect(readdirSync(path.join(out, '.npm-cache'))).toEqual(['keep.txt']);
  expect(leftovers(out)).toEqual([]);
}, 120_000);

test('invalid sources change nothing', () => {
  const out = path.join(work, 'invalid');
  writeLanguagePackages(out);
  const marked = path.join(out, 'de/index.js');
  write(marked, 'earlier result');
  const [first, ...rest] = sources.files;
  const last = rest.pop();
  const paths = ['../escape', '..', 'a/b', 'a\\b', '/a', 'en-gb/..', 'tarballs'];
  const names = ['', 'DE', 'en-GB', 'en_gb', 'en-', '-gb', 'en--gb', 'en-gb-x', undefined];
  for (const module of [...paths, ...names])
    expect(() => writeLanguagePackages(out, { files: [first, { ...last, module }] })).toThrow(
      'invalid module name'
    );
  expect(() => writeLanguagePackages(out, { files: [first, first] })).toThrow('duplicate module');
  // The wrong checksum is in the last entry, so the build reads the other entries first.
  const wrong = { files: [first, ...rest, { ...last, sha256: '0'.repeat(64) }] };
  expect(() => writeLanguagePackages(out, wrong)).toThrow('checksum differs');
  expect(() => packLanguagePackages(out, wrong)).toThrow('checksum differs');
  expect(read(marked)).toBe('earlier result');
  expect(existsSync(path.join(work, 'escape'))).toBe(false);
  expect(leftovers(out)).toEqual([]);
});

test('a refused license changes no earlier package or tarball', () => {
  const out = path.join(work, 'license');
  writeLanguagePackages(out);
  const earlier = [
    'de/index.js',
    'es/LICENSE.md',
    `tarballs/${path.basename(packages[0]!.tarball!)}`,
  ];
  for (const file of earlier) write(path.join(out, file), 'earlier result');
  const folders = readdirSync(out).sort();
  // The wrong entry is the last one, so the build accepts every other language first.
  const last = sources.files.at(-1);
  const refuses = (changes: object, message: string) => {
    const wrong = { files: [...sources.files.slice(0, -1), { ...last, ...changes }] };
    for (const build of [writeLanguagePackages, packLanguagePackages]) {
      expect(() => build(out, wrong)).toThrow(message);
      for (const file of earlier) expect(read(path.join(out, file))).toBe('earlier result');
      expect(readdirSync(out).sort()).toEqual(folders);
    }
  };
  refuses({ spdx: undefined }, 'is not a reviewed license');
  refuses({ spdx: 'GPL-3.0-only' }, 'is not a reviewed license');
  refuses({ spdx: 'FSFAP-no-warranty-disclaimer' }, 'the license text differs');
  refuses({ license: 'GPL-3.0-only' }, 'does not name the reviewed license');
  refuses({ license: 'MIT (changed)' }, '"license" differs');
});

test('the build refuses links and files that it did not generate', () => {
  const target = path.join(work, 'link-target');
  write(path.join(target, 'keep.txt'), 'keep');
  const refuses = (name: string, prepare: (out: string) => void, message: string) => {
    const out = path.join(work, 'refused', name);
    mkdirSync(path.dirname(out), { recursive: true });
    prepare(out);
    // Every check runs before npm starts.
    expect(() => packLanguagePackages(out)).toThrow(message);
    expect(readdirSync(target)).toEqual(['keep.txt']);
    expect(read(path.join(target, 'keep.txt'))).toBe('keep');
    return out;
  };
  const link = (to: string, at: string) => {
    mkdirSync(path.dirname(at), { recursive: true });
    symlinkSync(to, at);
  };
  const file = path.join(target, 'keep.txt');
  const tarball = path.basename(packages[0]!.tarball!);
  refuses('out-link', (out) => link(target, out), 'expected a regular folder');
  refuses('folder-link', (out) => link(target, path.join(out, 'es')), 'expected a regular folder');
  refuses('tarballs-link', (out) => link(target, path.join(out, 'tarballs')), 'regular folder');
  refuses('file-link', (out) => link(file, path.join(out, 'es/index.js')), 'expected a regular');
  refuses('tarball-link', (out) => link(file, path.join(out, 'tarballs', tarball)), 'regular file');
  refuses('dangling', (out) => link(path.join(work, 'none'), path.join(out, 'es')), 'folder');
  refuses('folder', (out) => mkdirSync(path.join(out, 'es/index.js'), { recursive: true }), 'file');

  const readmeOnly = (out: string) => write(path.join(out, 'es/README.md'), 'mine');
  const other = refuses('other-files', readmeOnly, 'not from @docx-editor.dev/hyphenation-es');
  expect(read(path.join(other, 'es/README.md'))).toBe('mine');
  // The check of the last language stops the build before it writes the first one.
  expect(readdirSync(other)).toEqual(['es']);
});

test('the English and Spanish packages hyphenate, with the English exception words', async () => {
  const hyphenated = async (module: string, words: string[]) => {
    const file = installed(`@docx-editor.dev/hyphenation-${module}`, 'index.js');
    const hyphenator = createHyphenator((await import(file)).default);
    return words.map((word) => {
      const points = [0, ...hyphenator.points(word), word.length];
      return points
        .slice(1)
        .map((point, index) => word.slice(points[index], point))
        .join('-');
    });
  };
  // The patterns alone give `ta-ble` no point, and `project` the point `pro-ject`.
  expect(
    await hyphenated('en', ['hyphenation', 'responsibilities', 'Table', 'project', 'associate'])
  ).toEqual(['hy-phen-ation', 're-spon-si-bil-i-ties', 'Ta-ble', 'project', 'as-so-ciate']);
  // British points differ. The patterns alone give `however` and `manuscript` no point.
  expect(
    await hyphenated('en-gb', ['hyphenation', 'responsibilities', 'However', 'manuscript'])
  ).toEqual(['hy-phen-a-tion', 're-spons-ib-il-it-ies', 'How-ever', 'ma-nu-script']);
  expect(
    await hyphenated('es', ['internacionalización', 'desarrollo', 'electricidad', 'mañana'])
  ).toEqual(['in-ter-na-cio-na-li-za-ción', 'de-sa-rro-llo', 'elec-tri-ci-dad', 'ma-ña-na']);
});
