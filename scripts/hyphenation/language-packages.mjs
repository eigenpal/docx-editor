#!/usr/bin/env node
// Build one independent package for each language of `packages/hyphenation-patterns`, such as
// `@docx-editor.dev/hyphenation-en`. Each package holds the patterns of one language, their
// declarations, and the notices of their source file. It has no dependencies.
//
// Usage:
//   node scripts/hyphenation/language-packages.mjs          write the package folders
//   node scripts/hyphenation/language-packages.mjs --pack   also write one tarball for each
//
// The output goes to `packages/hyphenation-patterns/languages/dist/`, which Git ignores and the
// package with every language does not ship. The script publishes nothing. Each package is always
// private and for local use, and it has the version of the package with every language.
//
// A build replaces only the files that it generates. It keeps every other file in the output
// folder, such as a tarball of an earlier version.

import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { TYPES, patternsDeclaration } from './pattern-build.mjs';
import {
  PACKAGE_DIR,
  PACKAGE_NAME,
  checkModuleName,
  headerLines,
  noticeSection,
  patternKey,
  patternModule,
  readPatternData,
  readSources,
} from './pattern-source.mjs';

/** The default output folder: one folder for each language, and `tarballs/`. */
export const LANGUAGES_DIR = path.join(PACKAGE_DIR, 'languages/dist');

const lines = (...items) => `${items.join('\n')}\n`;

/**
 * The package of one entry of `sources.json`, from the manifest of the package with every language.
 * It is always private and has no `publishConfig`, whatever that manifest holds.
 */
export function manifestOf(entry, base) {
  return {
    name: base.name.replace(/patterns$/, entry.module),
    version: base.version,
    private: true,
    description: `Hyphenation patterns for automatic hyphenation in @docx-editor.dev: ${entry.language}.`,
    sideEffects: false,
    type: 'module',
    engines: base.engines,
    exports: {
      '.': { types: './index.d.ts', default: './index.js' },
      './package.json': './package.json',
    },
    files: ['index.js', 'index.d.ts', 'LICENSE.md', 'README.md', 'THIRD_PARTY_NOTICES.md'],
    keywords: ['docx', 'hyphenation', 'hyphenation-patterns', 'liang'],
    author: base.author,
    license: entry.spdx,
    homepage: base.homepage,
    repository: base.repository,
  };
}

/** The tarball name that `npm pack` gives a package. */
const tarballOf = ({ name, version }) => `${name.slice(1).replace('/', '-')}-${version}.tgz`;

function readme(entry, manifest) {
  const keys = entry.subtags.map((subtag) => `\`${subtag}\``).join(', ');
  return lines(
    `# ${manifest.name}`,
    '',
    `This package holds the hyphenation patterns of one language: ${entry.language}. It has no dependencies. Use it with the \`patterns\` option of \`@docx-editor.dev/pro/hyphenation\`.`,
    ...(entry.note ? ['', entry.note] : []),
    '',
    '## Install',
    '',
    'Build the tarballs in a checkout of the [DOCX Editor repository](https://github.com/eigenpal/docx-editor):',
    '',
    '```bash',
    `bun run --filter '${PACKAGE_NAME}' pack:languages`,
    '```',
    '',
    'Copy the tarball of this package from `packages/hyphenation-patterns/languages/dist/tarballs/` to your project, and install it:',
    '',
    '```bash',
    `npm install ./${tarballOf(manifest)}`,
    '```',
    '',
    '## Use the patterns',
    '',
    `Pass one loader for each language tag (${keys}). The loader imports the patterns the first time that a document needs them:`,
    '',
    '```ts',
    "import { hyphenationModule } from '@docx-editor.dev/pro/hyphenation';",
    '',
    `const load = () => import('${manifest.name}');`,
    `const patterns = { ${entry.subtags.map((subtag) => `${patternKey(subtag)}: load`).join(', ')} };`,
    'const modules = [hyphenationModule({ licenseKey, patterns })];',
    '```',
    '',
    'For setup, see [Automatic hyphenation](https://www.docx-editor.dev/docs/2.x/pro/hyphenation).',
    '',
    '## License',
    '',
    `The patterns are third-party data under the license of their source file: \`${entry.spdx}\`. The EigenPal Pro License does not apply to this package. \`LICENSE.md\` holds the copyright and the license text. \`THIRD_PARTY_NOTICES.md\` also holds the source, the conversion, and the header of the source file.`
  );
}

/** Each file of one language package, by name. */
function filesOf(entry, base) {
  const { source, data } = readPatternData(entry);
  const manifest = manifestOf(entry, base);
  const notice = noticeSection(entry, data);
  return {
    'package.json': `${JSON.stringify(manifest, null, 2)}\n`,
    'index.js': patternModule(data, manifest.name),
    'index.d.ts': `${TYPES}\n${patternsDeclaration(entry)}`,
    'README.md': readme(entry, manifest),
    'LICENSE.md': lines(
      `# License of ${manifest.name}`,
      '',
      'This package contains third-party hyphenation patterns under the license of their source file. The EigenPal Pro License does not apply to this package.',
      '',
      ...notice
    ),
    'THIRD_PARTY_NOTICES.md': lines(
      `# Third-party notices of ${manifest.name}`,
      '',
      ...notice,
      '',
      `Source checksum (SHA-256): ${entry.sha256}`,
      '',
      data.conversion,
      '',
      'The header of the source file, without the comment marks:',
      '',
      '```text',
      ...headerLines(source),
      '```'
    ),
  };
}

/**
 * The entry, the manifest, and the file texts of each package. Checks every module name before
 * the name becomes part of a path, and the checksum, the license, and the notices of every
 * source file.
 */
function readPackages(sources) {
  const modules = new Set();
  for (const { module } of sources.files) {
    checkModuleName(module);
    if (modules.has(module)) throw new Error(`sources.json: duplicate module name "${module}"`);
    modules.add(module);
  }
  const base = JSON.parse(readFileSync(path.join(PACKAGE_DIR, 'package.json'), 'utf8'));
  return sources.files.map((entry) => {
    const texts = filesOf(entry, base);
    return { entry, manifest: JSON.parse(texts['package.json']), texts };
  });
}

/** Refuse a link or another kind of file at an output path. A link can lead out of the folder. */
function checkPath(target, kind) {
  const stat = lstatSync(target, { throwIfNoEntry: false });
  if (stat && !(kind === 'folder' ? stat.isDirectory() : stat.isFile()))
    throw new Error(`${target}: expected a regular ${kind}; the build does not replace it`);
}

/** Refuse to replace files in `directory` unless its manifest names the package `name`. */
function checkOwner(directory, fileNames, name) {
  if (!fileNames.some((file) => existsSync(path.join(directory, file)))) return;
  let owner;
  try {
    owner = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8')).name;
  } catch {
    // No readable manifest: the files are not from this build.
  }
  if (owner !== name)
    throw new Error(`${directory}: holds files that are not from ${name}; the build keeps them`);
}

/** Pack the package in `directory` into `stage`, offline. Returns the packed file names. */
function packInto(stage, directory, manifest, fileNames) {
  const [packed] = JSON.parse(
    execFileSync(
      'npm',
      [
        'pack',
        '--json',
        '--offline',
        '--ignore-scripts',
        '--update-notifier=false',
        '--logs-max=0',
        `--cache=${path.join(stage, 'npm-cache')}`,
        `--pack-destination=${stage}`,
      ],
      { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }
    )
  );
  const files = packed.files.map((file) => file.path);
  if ([...files].sort().join() !== [...fileNames].sort().join())
    throw new Error(`${manifest.name}: unexpected files in the tarball: ${files.join(', ')}`);
  if (!existsSync(path.join(stage, tarballOf(manifest))))
    throw new Error(`${manifest.name}: npm did not write ${tarballOf(manifest)}`);
  return files;
}

/**
 * Build the packages in a new folder inside `out`, then move each finished file to its place. An
 * error before the first move leaves the earlier results unchanged. The build removes only the
 * folder that it created.
 */
function build(out, sources, pack) {
  const root = path.resolve(out);
  const tarballs = path.join(root, 'tarballs');
  const packages = readPackages(sources);

  checkPath(root, 'folder');
  if (pack) checkPath(tarballs, 'folder');
  for (const { entry, manifest, texts } of packages) {
    const directory = path.join(root, entry.module);
    checkPath(directory, 'folder');
    for (const name of Object.keys(texts)) checkPath(path.join(directory, name), 'file');
    checkOwner(directory, Object.keys(texts), manifest.name);
    if (pack) checkPath(path.join(tarballs, tarballOf(manifest)), 'file');
  }

  mkdirSync(root, { recursive: true });
  const stage = mkdtempSync(path.join(root, '.build-'));
  try {
    const moves = [];
    const built = packages.map(({ entry, manifest, texts }) => {
      const staged = path.join(stage, entry.module);
      const directory = path.join(root, entry.module);
      mkdirSync(staged);
      for (const [name, text] of Object.entries(texts)) {
        writeFileSync(path.join(staged, name), text);
        moves.push([path.join(staged, name), path.join(directory, name)]);
      }
      const item = { directory, entry, manifest };
      if (!pack) return item;
      const files = packInto(stage, staged, manifest, Object.keys(texts));
      const tarball = path.join(tarballs, tarballOf(manifest));
      moves.push([path.join(stage, tarballOf(manifest)), tarball]);
      return { ...item, tarball, files };
    });
    for (const [from, to] of moves) {
      mkdirSync(path.dirname(to), { recursive: true });
      renameSync(from, to);
    }
    return built;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

/**
 * Write one package folder for each entry of `sources` to `out`. Replaces the generated files of
 * an earlier build and keeps all other files. Returns the folder, the entry, and the manifest of
 * each package.
 */
export function writeLanguagePackages(out = LANGUAGES_DIR, sources = readSources()) {
  return build(out, sources, false);
}

/**
 * Write the packages to `out` as `writeLanguagePackages` does, and one tarball for each to
 * `out/tarballs/`. Returns the packages with the tarball path and the packed file names of each.
 */
export function packLanguagePackages(out = LANGUAGES_DIR, sources = readSources()) {
  return build(out, sources, true);
}

if (path.resolve(process.argv[1] ?? '') === import.meta.filename) {
  const pack = process.argv.includes('--pack');
  for (const item of pack ? packLanguagePackages() : writeLanguagePackages())
    console.log(
      `${item.manifest.name}: ${path.relative(process.cwd(), item.tarball ?? item.directory)}`
    );
}
