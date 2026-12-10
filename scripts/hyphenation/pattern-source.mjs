// Convert one hyph-utf8 pattern file (TeX) to the pattern data of `@docx-editor.dev/pro/hyphenation`.
//
// The conversion removes the comments and the TeX commands. It keeps the patterns, the exception
// words, and the minimum letter counts unchanged. The result also holds the copyright and the
// license text of the source file verbatim, so that the notice stays with the data: MIT asks for
// the notice in all copies or substantial portions, and the Norwegian notice asks that changed
// copies keep the copyright notice and the notice.
//
// The generator (`generate-patterns.mjs`), the build (`packages/pro/tsup.config.ts`), and the
// tests use these functions.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { THIRD_PARTY_MARKER } from '../license-banner.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
/** The folder with the unchanged upstream files and `sources.json`. */
export const VENDOR_DIR = path.join(ROOT, 'packages/pro/vendor/hyphenation');
/** The folder with the generated JSON files. */
export const PATTERNS_DIR = path.join(ROOT, 'packages/pro/src/hyphenation/patterns');
/** The vendored files in this repository, for the links in the generated data. */
const REPOSITORY_FOLDER =
  'https://github.com/eigenpal/docx-editor/blob/main/packages/pro/vendor/hyphenation';

/**
 * How to find the license text in each file header, and the phrases that the text must
 * contain. The phrases make sure that the header still says what this project relies on.
 */
const NOTICES = {
  de: {
    after: /^\s*name:\s*MIT\s*$/,
    expect: ['Permission is hereby granted', 'permission notice shall be'],
  },
  da: {
    after: /^\s*name:\s*MIT\s*$/,
    expect: ['Permission is hereby granted', 'permission notice shall be'],
  },
  no: {
    after: /^\s*licence:\s*$/,
    expect: ['Copying and distribution of this file', 'notice and this notice are preserved.'],
  },
};

/** `sources.json`: the upstream commit and each vendored file with its checksum and license. */
export function readSources() {
  return JSON.parse(readFileSync(path.join(VENDOR_DIR, 'sources.json'), 'utf8'));
}

export const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

/** The upstream URL of one file at the pinned commit. */
export const upstreamUrl = (sources, file) =>
  `${sources.repository}/blob/${sources.commit}/${sources.path}/${file}`;

/** The download URL of one file at the pinned commit. */
export const rawUrl = (sources, file) =>
  `${sources.repository.replace('https://github.com/', 'https://raw.githubusercontent.com/')}/${sources.commit}/${sources.path}/${file}`;

/** The header of a pattern file: its leading comment lines, without the `%`. */
function headerLines(source) {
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

/** The license text (`text: >` block) that follows the anchor of `notice`, verbatim. */
function noticeOf(header, notice, file) {
  const anchor = header.findIndex((line) => notice.after.test(line));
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
  const text = body.join(' ');
  for (const phrase of notice.expect)
    if (!text.includes(phrase)) throw new Error(`${file}: license text lacks "${phrase}"`);
  if (text.includes('*/')) throw new Error(`${file}: comment terminator in license`);
  return body;
}

/** The words of a TeX group that opens with `command{`, without comments. */
function group(source, command) {
  const start = source.indexOf(`\\${command}{`);
  if (start < 0) return [];
  const body = source.slice(start + command.length + 2);
  // Strip comments first: a comment may hold a brace. The group then ends at its first brace.
  const text = body
    .split('\n')
    .map((line) => line.replace(/%.*/, ''))
    .join(' ');
  const end = text.indexOf('}');
  return text
    .slice(0, end < 0 ? undefined : end)
    .split(/\s+/)
    .filter((word) => word.length > 0);
}

function hyphenMins(source) {
  const typesetting = source.match(/typesetting:\s*%\s*left:\s*(\d+)\s*%\s*right:\s*(\d+)/);
  return { left: Number(typesetting?.[1] ?? 2), right: Number(typesetting?.[2] ?? 2) };
}

/**
 * The pattern data of one entry of `sources.json`, from the text of its vendored file. Throws
 * when the checksum differs from `sources.json` or the header does not say what is expected.
 */
export function convertPatternFile(sources, entry, source) {
  const actual = sha256(source);
  if (actual !== entry.sha256)
    throw new Error(`${entry.file}: checksum ${actual} differs from sources.json`);
  const notice = NOTICES[entry.module];
  if (!notice) throw new Error(`${entry.file}: no license anchor for module ${entry.module}`);
  const patterns = group(source, 'patterns');
  const exceptions = group(source, 'hyphenation');
  if (patterns.length === 0) throw new Error(`${entry.file}: no patterns`);
  for (const word of [...patterns, ...exceptions])
    if (/['"\\{}`<>]/.test(word)) throw new Error(`${entry.file}: unexpected word ${word}`);
  const header = headerLines(source);
  const mins = hyphenMins(source);
  return {
    $comment: 'Generated by scripts/hyphenation/generate-patterns.mjs. Do not edit by hand.',
    title: source.match(/^% title: (.+)$/m)?.[1]?.trim() ?? entry.file,
    copyright: copyrightOf(header, entry.file),
    license: entry.license,
    licenseText: noticeOf(header, notice, entry.file),
    notice: THIRD_PARTY_MARKER,
    source: {
      file: entry.file,
      sha256: entry.sha256,
      repository: `${REPOSITORY_FOLDER}/${entry.file}`,
      upstream: upstreamUrl(sources, entry.file),
    },
    conversion:
      'The comments and the TeX commands are removed. The patterns, the exception words, and the minimum letter counts are unchanged.',
    leftMin: mins.left,
    rightMin: mins.right,
    patterns: patterns.join(' '),
    exceptions: exceptions.join(' '),
  };
}

/** The JSON text of converted data, as the generator writes it. */
export const patternJson = (data) => `${JSON.stringify(data, null, 2)}\n`;

/**
 * The module that the build writes to `dist/hyphenation/patterns/`: the data as one ES module,
 * with the copyright and the license text in a legal comment (`/*!`). A minifier keeps that
 * comment, and the license banner of the build leaves the file without the Pro header.
 */
export function patternModule(data) {
  const lines = [
    data.title,
    ...data.copyright,
    `Source: ${data.source.file} (sha256 ${data.source.sha256})`,
    `  ${data.source.repository}`,
    `  ${data.source.upstream}`,
    `License: ${data.license}. See @docx-editor.dev/pro/licenses/hyphenation.md.`,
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
export const NOTICES_PATH = path.join(ROOT, 'packages/pro/licenses/hyphenation.md');

/**
 * The text of `packages/pro/licenses/hyphenation.md`: every notice of the shipped pattern data,
 * from `sources.json` and the generated data, in the order of `sources.json`.
 */
export function noticesMarkdown(sources, datas) {
  const lines = [
    '# Hyphenation patterns',
    '',
    'The hyphenation module of this package (`@docx-editor.dev/pro/hyphenation`) contains hyphenation patterns from the hyph-utf8 collection, converted to data modules for automatic hyphenation.',
    '',
    'The pattern data is third-party data. The EigenPal Pro License does not apply to it. Each language keeps the license of its source file, stated below. You can use, copy, change, and distribute the pattern data under those terms.',
    '',
    `- Source: ${sources.repository}, commit \`${sources.commit}\``,
    `- Unchanged copies of the source files: ${REPOSITORY_FOLDER.replace('/blob/', '/tree/')}`,
    '- Conversion: `scripts/hyphenation/generate-patterns.mjs` in the docx-editor repository. The conversion removes the comments and the TeX commands. It keeps the patterns, the exception words, and the minimum letter counts unchanged.',
    '',
    'Each language ships once, as `dist/hyphenation/patterns/<language>.js`. Each of these files holds a legal comment with the copyright and the license text of its source file, and states that the EigenPal Pro License does not apply to it. The build adds no Pro license header to these files. Its data also holds the copyright and the license text.',
  ];
  sources.files.forEach((entry, index) => {
    const data = datas[index];
    lines.push(
      '',
      `## ${entry.language} (\`${entry.file}\`)`,
      '',
      ...data.copyright,
      '',
      `License: ${entry.license}`,
      '',
      `- Unchanged source: ${data.source.repository}`,
      `- Upstream: ${data.source.upstream}`,
      `- SHA-256: \`${data.source.sha256}\``,
      '',
      '```text',
      ...data.licenseText,
      '```'
    );
  });
  return `${lines.join('\n')}\n`;
}
