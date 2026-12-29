#!/usr/bin/env node
// Check the built `@docx-editor.dev/hyphenation-patterns` package and every public package
// (run after `bun run build:packages`):
//
// - the data package ships each language once, as `dist/<language>.js` with its declarations;
// - no public package holds pattern data, imports a pattern package, or lists one as a runtime,
//   peer, or optional dependency: the host passes the patterns with the `patterns` option;
// - each data module keeps the copyright and the license text of its source file verbatim, and
//   says that the EigenPal Pro License does not apply to it;
// - the packed file list of the data package has the modules and `LICENSE.md`, and leaves out
//   the vendored source files and the JSON files;
// - both Node entries hyphenate text in every packaged language. Each example requests
//   only its own pattern module, and each module of `sources.json` needs an example.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { manifestOf } from './language-packages.mjs';
import { PACKAGE_DIR, PATTERNS_DIR, NOTICES_PATH, readSources } from './pattern-source.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const PRO = path.join(ROOT, 'packages/pro');
const DATA_DIST = path.join(PACKAGE_DIR, 'dist');
const DATA_MANIFEST = JSON.parse(readFileSync(path.join(PACKAGE_DIR, 'package.json'), 'utf8'));
const PACKAGE_NAME = DATA_MANIFEST.name;
const errors = [];
const sources = readSources();

/** The JavaScript files at or below `target`. A target that does not exist has none. */
function scriptsBelow(target) {
  if (!existsSync(target)) return [];
  if (statSync(target).isDirectory())
    return readdirSync(target).flatMap((name) => scriptsBelow(path.join(target, name)));
  return /\.[cm]?js$/.test(target) ? [target] : [];
}

// The package with every language, and the package of each language.
const patternPackages = [
  PACKAGE_NAME,
  ...sources.files.map((entry) => manifestOf(entry, DATA_MANIFEST).name),
];
const patternPackageOf = (specifier) =>
  patternPackages.find(
    (name) =>
      specifier === name || specifier.startsWith(`${name}/`) || specifier.startsWith(`${name}@`)
  );

/**
 * The pattern packages that a script loads. A minifier can rename `require`, so the first
 * argument of any call counts. Comments and other strings can name a package.
 */
function importedPatternPackages(file, content) {
  const found = new Set();
  if (!patternPackages.some((name) => content.includes(name))) return found;
  const pending = [
    ts.createSourceFile(file, content, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS),
  ];
  while (pending.length > 0) {
    const node = pending.pop();
    let specifier;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      specifier = node.moduleSpecifier;
    else if (ts.isCallExpression(node)) specifier = node.arguments[0];
    if (specifier && ts.isStringLiteralLike(specifier)) {
      const name = patternPackageOf(specifier.text);
      if (name) found.add(name);
    }
    ts.forEachChild(node, (child) => {
      pending.push(child);
    });
  }
  return found;
}

// Discover the public packages, so that a new package cannot bypass this check.
const publicPackages = readdirSync(path.join(ROOT, 'packages')).flatMap((name) => {
  const directory = path.join(ROOT, 'packages', name);
  const manifestPath = path.join(directory, 'package.json');
  if (directory === PACKAGE_DIR || !existsSync(manifestPath)) return [];
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  return manifest.private === true ? [] : [{ directory, manifest }];
});

// 1. One data module per language, with its notice, and no copy of the data anywhere else.
const notices = readFileSync(NOTICES_PATH, 'utf8');
const probes = [];
for (const entry of sources.files) {
  const data = JSON.parse(readFileSync(path.join(PATTERNS_DIR, `${entry.module}.json`), 'utf8'));
  const modulePath = path.join(DATA_DIST, `${entry.module}.js`);
  if (!existsSync(modulePath) || !existsSync(path.join(DATA_DIST, `${entry.module}.d.ts`))) {
    errors.push(`${entry.module}: no dist/${entry.module}.js with its declarations`);
    continue;
  }
  const module = readFileSync(modulePath, 'utf8');
  const comment = module.slice(0, module.indexOf('*/'));
  const commentText = comment
    .split('\n')
    .map((line) => line.replace(/^ \*( |$)/, ''))
    .join('\n');
  const credits = entry.origin ? [entry.origin] : [];
  for (const line of [
    ...data.copyright,
    ...data.licenseText.filter(Boolean),
    ...credits,
    data.notice,
  ])
    if (!commentText.includes(line))
      errors.push(`${entry.module}.js: the legal comment lacks "${line}"`);
  if (module.includes('EigenPal Pro Evaluation License 1.0'))
    errors.push(`${entry.module}.js: has the Pro license header`);
  for (const line of [...data.copyright, ...credits])
    if (!notices.includes(line)) errors.push(`LICENSE.md: lacks "${line}"`);
  if (!notices.includes(entry.file)) errors.push(`LICENSE.md: lacks ${entry.file}`);
  // A long run of patterns from the middle of the data: present in the data module only.
  const middle = data.patterns.split(' ');
  const probe = middle.slice(middle.length >> 1, (middle.length >> 1) + 12).join(' ');
  probes.push({ module: entry.module, modulePath, probe, holders: [] });
}

/** Record each language whose data is in `content`. */
function findPatternData(file, content) {
  // A bundler can write a letter such as "ä" as "\xE4" or "\u00E4".
  const text = content.replace(/\\x([\da-f]{2})|\\u([\da-f]{4})/gi, (_, byte, unit) =>
    String.fromCharCode(parseInt(byte ?? unit, 16))
  );
  for (const { probe, holders } of probes) if (text.includes(probe)) holders.push(file);
}

for (const file of scriptsBelow(DATA_DIST)) findPatternData(file, readFileSync(file, 'utf8'));
for (const { directory, manifest } of publicPackages) {
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies'])
    for (const [name, range] of Object.entries(manifest[field] ?? {})) {
      const dependency = patternPackageOf(name) ?? patternPackageOf(range.replace(/^npm:/, ''));
      if (dependency) errors.push(`${manifest.name}: "${field}" lists ${dependency}`);
    }
  // `files` can also list scripts outside `dist/`. Read each script once, one at a time.
  const targets = [...new Set(['dist', ...(manifest.files ?? [])])].map((name) =>
    path.join(directory, name)
  );
  for (const file of new Set(targets.flatMap(scriptsBelow))) {
    const content = readFileSync(file, 'utf8');
    findPatternData(file, content);
    for (const name of importedPatternPackages(file, content))
      errors.push(`${manifest.name}: ${path.relative(ROOT, file)} imports ${name}`);
    // No build of the Pro package names the data package, not even in a message.
    if (directory === PRO && content.includes(PACKAGE_NAME))
      errors.push(`pro: ${path.relative(ROOT, file)} names ${PACKAGE_NAME}`);
  }
}
for (const { module, modulePath, holders } of probes)
  if (holders.length !== 1 || holders[0] !== modulePath)
    errors.push(
      `${module}: pattern data in ${holders.map((file) => path.relative(ROOT, file)).join(', ') || 'no file'}`
    );

// 2. The packed file list of the data package.
const packed = JSON.parse(
  execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: PACKAGE_DIR,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
)[0].files.map((file) => file.path);
for (const entry of sources.files)
  for (const file of [`dist/${entry.module}.js`, `dist/${entry.module}.d.ts`])
    if (!packed.includes(file)) errors.push(`npm pack: lacks ${file}`);
// `notices:generate` writes the notices of published packages only, and this one is held back
// while it is private.
const required = ['LICENSE.md', 'README.md', 'dist/types.d.ts', 'dist/index.js', 'dist/index.d.ts'];
if (DATA_MANIFEST.private !== true) required.push('THIRD_PARTY_NOTICES.md');
for (const file of required) if (!packed.includes(file)) errors.push(`npm pack: lacks ${file}`);
for (const file of packed)
  if (file.startsWith('vendor/') || file.startsWith('src/') || file.endsWith('.tex'))
    errors.push(`npm pack: ships ${file}`);

// 3. Both entries use w:lang (CT_Language, ECMA-376 Part 1 §17.3.2.20) when the document
// enables w:autoHyphenation (CT_OnOff, §17.15.1.10).
const program = (load) => `
${load}
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const TEXT = {
  'de-DE': 'Die Bundesverfassungsgerichtsentscheidung und die Donaudampfschifffahrt',
  'da-DK': 'Forsikringsselskabet og arbejdsmarkedsforholdene og beskaeftigelsesministeriet',
  'nb-NO': 'Forsikringsselskapet og arbeidsmarkedsdepartementet og kompetanseutviklingsprogrammene',
  'fr-FR': 'Internationalisation et informations administratives confidentielles',
  'pl-PL': 'Informacje międzynarodowych przedstawicieli przedsiębiorstw gospodarczych',
  'en-US': 'The internationalization representatives and their telecommunications responsibilities',
  'en-GB': 'The internationalisation representatives and their telecommunications responsibilities',
  'es-ES': 'La internacionalización y las responsabilidades gubernamentales administrativas',
};
const run = (lang) => '<w:p><w:r><w:rPr><w:lang w:val="' + lang + '"/></w:rPr><w:t>' + TEXT[lang] + '</w:t></w:r></w:p>';
const docx = (lang) => fflate.zipSync({
  '[Content_Types].xml': fflate.strToU8('<Types xmlns="' + CT + '"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="' + MAIN + '.document.main+xml"/><Override PartName="/word/settings.xml" ContentType="' + MAIN + '.settings+xml"/></Types>'),
  '_rels/.rels': fflate.strToU8('<Relationships xmlns="' + REL + '"><Relationship Id="rId1" Type="' + R + '/officeDocument" Target="word/document.xml"/></Relationships>'),
  'word/_rels/document.xml.rels': fflate.strToU8('<Relationships xmlns="' + REL + '"><Relationship Id="rId2" Type="' + R + '/settings" Target="settings.xml"/></Relationships>'),
  'word/settings.xml': fflate.strToU8('<w:settings xmlns:w="' + W + '"><w:autoHyphenation/></w:settings>'),
  'word/document.xml': fflate.strToU8('<w:document xmlns:w="' + W + '"><w:body>' + run(lang) + '<w:sectPr><w:pgSz w:w="3000" w:h="9000"/><w:pgMar w:left="400" w:right="400" w:top="400" w:bottom="400"/></w:sectPr></w:body></w:document>'),
});
(async () => {
  // Every language of the package, mixed with a language that the host supplies.
  const { hyphenationPatterns } = await import('${PACKAGE_NAME}');
  const used = new Set();
  const recorded = Object.entries(hyphenationPatterns).map(([key, load]) => [
    key,
    () => { used.add(key); return load(); },
  ]);
  const patterns = {
    ...Object.fromEntries(recorded),
    sv: () => ({ leftMin: 2, rightMin: 2, patterns: 's1b', exceptions: '' }),
  };
  hyphenation.installHyphenation({ patterns });
  const result = {};
  for (const lang of Object.keys(TEXT)) {
    used.clear();
    const opened = exporter.openDocumentForExport(docx(lang));
    if (!opened.ok) throw new Error('open failed');
    const spans = [];
    layout.forEachSemanticSpan(await opened.session.layout(), ({ span }) => spans.push(span.text));
    opened.session.dispose();
    const key = lang in patterns ? lang : lang.split('-')[0];
    result[lang] = { key, hyphenates: spans.includes('-') && used.size === 1 && used.has(key) };
  }
  console.log(JSON.stringify(result));
})().catch((error) => { console.error(error); process.exit(1); });
`;
const variants = {
  esm: [
    '--input-type=module',
    program(
      "import * as fflate from 'fflate'; import * as hyphenation from '@docx-editor.dev/pro/hyphenation'; import * as exporter from '@docx-editor.dev/core/export'; import * as layout from '@docx-editor.dev/core/layout';"
    ),
  ],
  cjs: [
    '--input-type=commonjs',
    program(
      "const fflate = require('fflate'); const hyphenation = require('@docx-editor.dev/pro/hyphenation'); const exporter = require('@docx-editor.dev/core/export'); const layout = require('@docx-editor.dev/core/layout');"
    ),
  ],
};
for (const [name, [inputType, code]] of Object.entries(variants)) {
  let output = '';
  try {
    output = execFileSync(process.execPath, [inputType, '-e', code], {
      cwd: PRO,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    errors.push(
      `${name}: ${String(error.stderr || error.message)
        .trim()
        .split('\n')
        .slice(0, 5)
        .join(' ')}`
    );
    continue;
  }
  const result = JSON.parse(output.trim().split('\n').at(-1));
  const covered = new Set();
  for (const [lang, { key, hyphenates }] of Object.entries(result))
    if (hyphenates) covered.add(key);
    else errors.push(`${name}: ${lang} text does not hyphenate with its own patterns`);
  // An example that is absent must fail too: each module needs one through any of its subtags.
  for (const entry of sources.files)
    if (!entry.subtags.some((subtag) => covered.has(subtag)))
      errors.push(
        `${name}: no example text hyphenates with module ${entry.module} (${entry.subtags.join(', ')})`
      );
}

if (errors.length > 0) {
  console.error(`Hyphenation package check failed:\n- ${errors.join('\n- ')}`);
  process.exit(1);
}
console.log(
  `Hyphenation package check passed: ${sources.files.length} languages in ${PACKAGE_NAME}, each shipped once with its notice, absent from ${publicPackages.length} public packages, and hyphenating as the patterns of the Pro ESM and CJS entries.`
);
