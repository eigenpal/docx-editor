// Convert one TeX hyphenation pattern file to the data of `@docx-editor.dev/hyphenation-patterns`.
//
// The conversion removes the comments and the TeX commands. It keeps the patterns, the exception
// words, and the minimum letter counts unchanged. The result also holds the copyright and the
// license text of the source file verbatim, so that the notice stays with the data: MIT asks for
// the notice in all copies or substantial portions, and the Norwegian notice asks that changed
// copies keep the copyright notice and the notice.
//
// The generator (`generate-patterns.mjs`), the build (`packages/hyphenation-patterns/scripts/build.mjs`),
// and the tests use these functions.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { THIRD_PARTY_MARKER } from '../license-banner.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
/** The name of the package that holds every language. */
export const PACKAGE_NAME = '@docx-editor.dev/hyphenation-patterns';
/** The folder of that package. */
export const PACKAGE_DIR = path.join(ROOT, 'packages/hyphenation-patterns');
/** The folder with the unchanged upstream files and `sources.json`. */
export const VENDOR_DIR = path.join(PACKAGE_DIR, 'vendor');
/** The folder with the generated JSON files. */
export const PATTERNS_DIR = path.join(PACKAGE_DIR, 'src');
/** The vendored files in this repository, for the links in the generated data. */
const REPOSITORY_FOLDER =
  'https://github.com/eigenpal/docx-editor/blob/main/packages/hyphenation-patterns/vendor';

/** The header line before the license text of each language. */
const LICENSE_ANCHORS = {
  de: /^\s*name:\s*MIT\s*$/,
  da: /^\s*name:\s*MIT\s*$/,
  fr: /^\s*name:\s*MIT\s*$/,
  pl: /^\s*name:\s*MIT\s*$/,
  no: /^\s*licence:\s*$/,
  en: /^\s*licence:\s*$/,
  'en-gb': /^\s*name:\s*MIT\s*$/,
  es: /^\s*name:\s*MIT\/X11\s*$/,
};

/**
 * The licenses that the packages can ship, by the `spdx` value of `sources.json`. `label` starts
 * the `license` value of `sources.json`. `terms` is the `termsHash` of the complete license text.
 * Add a license only after a review of its complete text.
 */
const REVIEWED_LICENSES = new Map([
  [
    'MIT',
    {
      label: 'MIT',
      terms: 'fe2a9817987f862eaced948f0468c7f51d2fedfc48c5c505b246a49a3870e9a5',
    },
  ],
  [
    'FSFAP-no-warranty-disclaimer',
    {
      label: 'FSFAP-no-warranty-disclaimer',
      terms: '8940d49ecfdc619ab795d73e033ace38bf1d01806d39d59cc209f6bc221650f7',
    },
  ],
  [
    'LicenseRef-Norwegian-Hyphenation-Notice',
    {
      label: 'All-permissive',
      terms: 'a5bcf3af0c8c6761bdd8eda3065048a16a0ebc63ee966f8516e609ce83234e36',
    },
  ],
]);

/**
 * Refuse a module name that is not a language, such as `en`, or a language with a region, such as
 * `en-gb`. The name becomes part of file paths, package names, and generated code. The pattern
 * also keeps `tarballs`, the folder of the packed packages, from being a language folder.
 */
export function checkModuleName(module) {
  if (typeof module !== 'string' || !/^[a-z]{2,3}(-[a-z]{2})?$/.test(module))
    throw new Error(`sources.json: invalid module name ${JSON.stringify(module)}`);
}

/**
 * One key of the `patterns` option as an object key in generated code: `en`, or `'en-GB'` with
 * quotes, because a hyphen is not valid in an identifier.
 */
export const patternKey = (tag) => (/^[a-z]+$/.test(tag) ? tag : `'${tag}'`);

/** `sources.json`: the upstream commit and each vendored file with its checksum and license. */
export function readSources() {
  return JSON.parse(readFileSync(path.join(VENDOR_DIR, 'sources.json'), 'utf8'));
}

export const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

/** The upstream URL of one file at the pinned commit. */
export const upstreamUrl = (entry) =>
  `${entry.repository}/blob/${entry.commit}/${entry.path}/${entry.file}`;

/** The download URL of one file at the pinned commit. */
export const rawUrl = (entry) =>
  `${entry.repository.replace('https://github.com/', 'https://raw.githubusercontent.com/')}/${entry.commit}/${entry.path}/${entry.file}`;

/** The header of a pattern file: its leading comment lines, without the `%`. */
export function headerLines(source) {
  const lines = [];
  for (const line of source.split('\n')) {
    if (!line.startsWith('%')) break;
    lines.push(line.slice(1));
  }
  return lines;
}

const indentOf = (line) => line.length - line.trimStart().length;

/** The `copyright:` entry of a header with its continuation lines, verbatim. */
function copyrightOf(header, file) {
  const start = header.findIndex((line) => /^\s*copyright:/.test(line));
  if (start < 0) throw new Error(`${file}: no copyright line`);
  const first = header[start].replace(/^\s*copyright:\s*/, '');
  const valueIndent = header[start].indexOf(first);
  const lines = [first];
  for (let index = start + 1; index < header.length; index++) {
    const line = header[index];
    if (line.trim() === '' || indentOf(line) < valueIndent) break;
    lines.push(line.trim());
  }
  if (!lines[0].startsWith('Copyright')) throw new Error(`${file}: unexpected copyright line`);
  return lines;
}

/** The license text (`text: >` block) that follows the line `anchorPattern`, verbatim. */
function licenseTextOf(header, anchorPattern, file) {
  const anchor = header.findIndex((line) => anchorPattern.test(line));
  const start = header.findIndex(
    (line, index) => index > anchor && /^\s*(- )?text:\s*>\s*$/.test(line)
  );
  if (anchor < 0 || start < 0) throw new Error(`${file}: no license text`);
  const body = [];
  let indent = null;
  for (let index = start + 1; index < header.length; index++) {
    const line = header[index];
    // A blank line separates paragraphs of the block; the block ends at a line indented less.
    if (line.trim() === '') {
      body.push('');
      continue;
    }
    indent ??= indentOf(line);
    if (indentOf(line) < indent) break;
    body.push(line.slice(indent).trimEnd());
  }
  while (body.at(-1) === '') body.pop();
  if (body.some((line) => line.includes('*/')))
    throw new Error(`${file}: comment terminator in license`);
  return body;
}

/** The checksum of a license text. Line breaks, spaces, and the style of quotes do not change it. */
const termsHash = (licenseText) =>
  sha256(licenseText.join(' ').replace(/\s+/g, ' ').replace(/[“”]/g, '"').trim());

/** Refuse a license that is not reviewed, or that differs from the text of the source file. */
function checkLicense(entry, licenseText) {
  const reviewed = REVIEWED_LICENSES.get(entry.spdx);
  if (!reviewed)
    throw new Error(
      `${entry.file}: "spdx" ${JSON.stringify(entry.spdx)} is not a reviewed license`
    );
  if (termsHash(licenseText) !== reviewed.terms)
    throw new Error(
      `${entry.file}: the license text differs from the reviewed ${entry.spdx} terms`
    );
  if (String(entry.license).split(' (')[0] !== reviewed.label)
    throw new Error(`${entry.file}: "license" does not name the reviewed license ${entry.spdx}`);
}

/**
 * The notices of one entry of `sources.json`, from the contents of its vendored file. Throws when
 * the checksum differs from `sources.json`, or when the license is not a reviewed license.
 */
function noticesOf(entry, source) {
  if (sha256(source) !== entry.sha256)
    throw new Error(`${entry.file}: the checksum differs from sources.json`);
  const anchor = LICENSE_ANCHORS[entry.module];
  if (!anchor) throw new Error(`${entry.file}: no license anchor for module ${entry.module}`);
  const text = String(source);
  const header = headerLines(text);
  const licenseText = licenseTextOf(header, anchor, entry.file);
  checkLicense(entry, licenseText);
  return {
    title: text.match(/^% title: (.+)$/m)?.[1]?.trim() ?? entry.file,
    copyright: copyrightOf(header, entry.file),
    license: entry.license,
    licenseText,
    notice: THIRD_PARTY_MARKER,
    source: {
      file: entry.file,
      sha256: entry.sha256,
      repository: `${REPOSITORY_FOLDER}/${entry.file}`,
      upstream: upstreamUrl(entry),
      ...(entry.origin ? { origin: entry.origin } : {}),
    },
  };
}

/**
 * Refuse generated data whose notices differ from its vendored file, or whose license is not a
 * reviewed license.
 */
export function checkPatternData(entry, source, data) {
  for (const [field, value] of Object.entries(noticesOf(entry, source)))
    if (!isDeepStrictEqual(data[field], value))
      throw new Error(
        `${entry.module}.json: "${field}" differs from ${entry.file}; run scripts/hyphenation/generate-patterns.mjs`
      );
}

/**
 * The vendored text and the generated data of one entry of `sources.json`, after
 * `checkPatternData`. Each build reads every language with this function before it writes a file.
 */
export function readPatternData(entry) {
  checkModuleName(entry.module);
  const source = readFileSync(path.join(VENDOR_DIR, entry.file));
  const data = JSON.parse(readFileSync(path.join(PATTERNS_DIR, `${entry.module}.json`), 'utf8'));
  checkPatternData(entry, source, data);
  return { source: source.toString('utf8'), data };
}

/**
 * The pattern data of one entry of `sources.json`, from the text of its vendored file. `parse`
 * is `parseTexPatterns` of `packages/pro/src/hyphenation/pattern-formats.ts`, the parser that
 * hosts also use; the caller passes it, so that this file loads in Node without TypeScript.
 * Throws when the checksum differs from `sources.json` or the license is not a reviewed license.
 */
export function convertPatternFile(sources, entry, source, parse) {
  const notices = noticesOf(entry, source);
  const parsed = parse(source);
  return {
    $comment: 'Generated by scripts/hyphenation/generate-patterns.mjs. Do not edit by hand.',
    ...notices,
    conversion:
      'Conversion removes comments and source commands. It preserves patterns, exceptions, and minimum letter counts.',
    leftMin: parsed.leftMin,
    rightMin: parsed.rightMin,
    patterns: parsed.patterns,
    exceptions: parsed.exceptions,
  };
}

/** The JSON text of converted data, as the generator writes it. */
export const patternJson = (data) => `${JSON.stringify(data, null, 2)}\n`;

/**
 * The module that the build writes to `dist/<module>.js`: the data as one ES module, with the
 * copyright and the license text in a legal comment (`/*!`). A minifier in a host app keeps that
 * comment. `packageName` is the package whose `LICENSE.md` the comment names.
 */
export function patternModule(data, packageName = PACKAGE_NAME) {
  const lines = [
    data.title,
    ...data.copyright,
    `Source: ${data.source.file} (sha256 ${data.source.sha256})`,
    `  ${data.source.repository}`,
    `  ${data.source.upstream}`,
    `License: ${data.license}. See ${packageName}/LICENSE.md.`,
    ...(data.source.origin ? [`Origin: ${data.source.origin}`] : []),
    data.notice,
    `Conversion: ${data.conversion}`,
    '',
    'The license text of the source file, verbatim:',
    '',
    ...data.licenseText,
  ];
  const comment = ['/*!', ...lines.map((line) => (line ? ` * ${line}` : ' *')), ' */'].join('\n');
  if (lines.some((line) => line.includes('*/'))) throw new Error('Comment terminator in notice');
  return `${comment}\nexport default ${JSON.stringify(data)};\n`;
}

/** Where the notices are in the repository and in the package. */
export const NOTICES_PATH = path.join(PACKAGE_DIR, 'LICENSE.md');

/**
 * The notice of one language: its copyright, license, source, optional origin, and verbatim
 * license text.
 */
export const noticeSection = (entry, data) => [
  `## ${entry.language} (\`${entry.file}\`)`,
  '',
  ...data.copyright,
  '',
  `License: ${entry.license}`,
  '',
  `Source: ${data.source.upstream}`,
  `Unchanged copy: ${data.source.repository}`,
  '',
  ...(entry.origin ? [`Origin: ${entry.origin}`, ''] : []),
  '```text',
  ...data.licenseText,
  '```',
];

/**
 * The text of `packages/hyphenation-patterns/LICENSE.md`: every notice of the shipped pattern data,
 * from `sources.json` and the generated data, in the order of `sources.json`.
 */
export function noticesMarkdown(sources, datas) {
  const lines = [
    `# Licenses of ${PACKAGE_NAME}`,
    '',
    'This package contains third-party hyphenation patterns. Each language keeps the license of its source file, below. The EigenPal Pro License does not apply to this package. The patterns are converted to data modules without change.',
  ];
  sources.files.forEach((entry, index) => lines.push('', ...noticeSection(entry, datas[index])));
  return `${lines.join('\n')}\n`;
}
