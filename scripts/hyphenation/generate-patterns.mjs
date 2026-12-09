#!/usr/bin/env bun
// Generate the hyphenation pattern modules of `packages/pro/src/hyphenation/patterns/` from the
// hyph-utf8 collection (https://github.com/hyphenation/tex-hyphen).
//
// Each pattern file has its own license, and the EigenPal Pro License does not apply to it. Add
// a language only when its file is under a permissive license, such as MIT, that lets the data
// ship inside the Pro package with its notice. Do not add a file whose only license is a copyleft
// or LaTeX Project Public License. The notices travel with the package in
// `packages/pro/licenses/hyphenation.md`. Each module states in its header that it is
// third-party data, and the license banner of the build leaves such a file without the Pro header.
//
// Usage: bun scripts/hyphenation/generate-patterns.mjs

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { THIRD_PARTY_MARKER } from '../license-banner.mjs';

/** The tex-hyphen commit that the modules come from. Change it only on purpose. */
const COMMIT = '5684c0f51c0b81133db2efbe60a408b4155a3ff5';
const BASE = `https://raw.githubusercontent.com/hyphenation/tex-hyphen/${COMMIT}/hyph-utf8/tex/generic/hyph-utf8/patterns/tex`;

/**
 * Each module and its source file. `license` names the license that this project uses the file
 * under. The copyright lines and the license text come verbatim from the file's own header, and
 * `expect` checks that the header still says what this project relies on.
 */
const LANGUAGES = [
  {
    module: 'de',
    file: 'hyph-de-1996.tex',
    license: 'MIT',
    noticeAfter: /^\s*name:\s*MIT\s*$/,
    expect: ['Permission is hereby granted', 'permission notice shall be'],
  },
  {
    module: 'da',
    file: 'hyph-da.tex',
    license: 'MIT (the file is available under MIT or LPPL 1.3 or later; MIT is used)',
    noticeAfter: /^\s*name:\s*MIT\s*$/,
    expect: ['Permission is hereby granted', 'permission notice shall be'],
  },
  {
    module: 'no',
    file: 'hyph-no.tex',
    license: 'All-permissive (copying and distribution, with or without modification)',
    noticeAfter: /^\s*licence:\s*$/,
    expect: ['Copying and distribution of this file', 'notice and this notice are preserved.'],
  },
];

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

/** The license text (`text: >` block) that follows `noticeAfter` in a header, verbatim. */
function noticeOf(header, language) {
  const anchor = header.findIndex((line) => language.noticeAfter.test(line));
  const start = header.findIndex(
    (line, index) => index > anchor && /^\s*(- )?text:\s*>\s*$/.test(line)
  );
  if (anchor < 0 || start < 0) throw new Error(`${language.file}: no license text`);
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
  for (const phrase of language.expect)
    if (!text.includes(phrase)) throw new Error(`${language.file}: license text lacks "${phrase}"`);
  if (text.includes('*/')) throw new Error(`${language.file}: comment terminator in license`);
  return body;
}

/** Where the license texts are in the published package. */
const LICENSES = '@docx-editor.dev/pro/licenses';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, '../../packages/pro/src/hyphenation/patterns');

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

mkdirSync(out, { recursive: true });
for (const language of LANGUAGES) {
  const response = await fetch(`${BASE}/${language.file}`);
  if (!response.ok) throw new Error(`${language.file}: HTTP ${response.status}`);
  const source = await response.text();
  const patterns = group(source, 'patterns');
  const exceptions = group(source, 'hyphenation');
  if (patterns.length === 0) throw new Error(`${language.file}: no patterns`);
  for (const word of [...patterns, ...exceptions])
    if (/['\\{}`]/.test(word)) throw new Error(`${language.file}: unexpected word ${word}`);
  const mins = hyphenMins(source);
  const sourceHeader = headerLines(source);
  const copyright = copyrightOf(sourceHeader, language.file);
  const notice = noticeOf(sourceHeader, language);
  // A `/*!` comment is a legal comment: the minified build keeps it in the chunk of the module.
  const header = [
    `Generated by scripts/hyphenation/generate-patterns.mjs. Do not edit by hand.`,
    ``,
    `${source.match(/^% title: (.+)$/m)?.[1]?.trim() ?? language.file}`,
    ...copyright,
    `Source: hyph-utf8 ${language.file}, https://github.com/hyphenation/tex-hyphen at ${COMMIT}`,
    `License: ${language.license}. See ${LICENSES}/hyphenation.md.`,
    THIRD_PARTY_MARKER,
    ``,
    `The license text of the source file, verbatim:`,
    ``,
    ...notice,
  ];
  const module = [
    `/*!`,
    ...header.map((line) => (line ? ` * ${line}` : ` *`)),
    ` */`,
    ``,
    `import type { HyphenationPatternData } from '../liang-hyphenator.ts';`,
    ``,
    `const data: HyphenationPatternData = {`,
    `  leftMin: ${mins.left},`,
    `  rightMin: ${mins.right},`,
    `  patterns: '${patterns.join(' ')}',`,
    `  exceptions: '${exceptions.join(' ')}',`,
    `};`,
    `export default data;`,
    ``,
  ].join('\n');
  writeFileSync(path.join(out, `${language.module}.ts`), module);
  console.log(
    `${language.module}: ${patterns.length} patterns, ${exceptions.length} exceptions, min ${mins.left}/${mins.right}`
  );
}

// Format the modules as the repository's `bun run format` would.
execFileSync(path.resolve(here, '../../node_modules/.bin/prettier'), ['--write', out], {
  stdio: 'inherit',
});
