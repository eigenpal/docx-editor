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

/** Each module, its source file, and the copyright and license that the file states. */
const LANGUAGES = [
  {
    module: 'de',
    file: 'hyph-de-1996.tex',
    copyright:
      'Copyright (c) 2013-2024 Stephan Hennig, Werner Lemberg, Günter Milde, Sander van Geloven, Georg Pfeiffer, Gisbert W. Selke, Tobias Wendorf, Keno Wehr',
    license: 'MIT',
    notice: 'mit',
  },
  {
    module: 'da',
    file: 'hyph-da.tex',
    copyright: 'Copyright (C) 1994 Frank Jensen',
    license: 'MIT (the file is available under MIT or LPPL 1.3 or later; MIT is used)',
    notice: 'mit',
  },
  {
    module: 'no',
    file: 'hyph-no.tex',
    copyright: 'Copyright (C) 2004, 2005 Rune Kleveland, Ole Michael Selberg',
    license: 'All-permissive (copying and distribution, with or without modification)',
    notice: 'permissive',
  },
];

/** The license notices that must stay with each copy, in the words of the source files. */
const NOTICES = {
  mit: [
    'Permission is hereby granted, free of charge, to any person obtaining a copy of this',
    'software and associated documentation files (the "Software"), to deal in the Software',
    'without restriction, including without limitation the rights to use, copy, modify, merge,',
    'publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons',
    'to whom the Software is furnished to do so, subject to the following conditions:',
    '',
    'The above copyright notice and this permission notice shall be included in all copies or',
    'substantial portions of the Software.',
    '',
    'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,',
    'INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR',
    'PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE',
    'FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR',
    'OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER',
    'DEALINGS IN THE SOFTWARE.',
  ],
  permissive: [
    'Copying and distribution of this file, with or without modification,',
    'is permitted in any medium without royalty provided the copyright',
    'notice and this notice are preserved.',
  ],
};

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
  // A `/*!` comment is a legal comment: the minified build keeps it in the chunk of the module.
  const header = [
    `Generated by scripts/hyphenation/generate-patterns.mjs. Do not edit by hand.`,
    ``,
    `${source.match(/^% title: (.+)$/m)?.[1]?.trim() ?? language.file}`,
    `${language.copyright}`,
    `Source: hyph-utf8 ${language.file}, https://github.com/hyphenation/tex-hyphen at ${COMMIT}`,
    `License: ${language.license}. See ${LICENSES}/hyphenation.md.`,
    THIRD_PARTY_MARKER,
    ``,
    ...NOTICES[language.notice],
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
