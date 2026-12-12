#!/usr/bin/env bun
// Generate the data of `@docx-editor.dev/hyphenation-patterns` (`packages/hyphenation-patterns/src/`)
// and its `LICENSE.md` from the unchanged source files in `packages/hyphenation-patterns/vendor/`.
//
// Each pattern file has its own license. Add a language only when its file is under a permissive
// license, such as MIT, that lets the converted data ship with its notice. Do not add a file whose
// only license is a copyleft license or the LaTeX Project Public License. See
// `packages/hyphenation-patterns/vendor/README.md`.
//
// Usage:
//   bun scripts/hyphenation/generate-patterns.mjs           write the JSON files and the notices
//   bun scripts/hyphenation/generate-patterns.mjs --fetch   first download the vendored files
//
// The script refuses a file whose checksum differs from `sources.json`.

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  NOTICES_PATH,
  PATTERNS_DIR,
  noticesMarkdown,
  VENDOR_DIR,
  convertPatternFile,
  patternJson,
  rawUrl,
  readSources,
  sha256,
} from './pattern-source.mjs';
import { parseTexPatterns } from '../../packages/pro/src/hyphenation/pattern-formats.ts';

const sources = readSources();

if (process.argv.includes('--fetch')) {
  for (const entry of sources.files) {
    const response = await fetch(rawUrl(entry));
    if (!response.ok) throw new Error(`${entry.file}: HTTP ${response.status}`);
    const text = await response.text();
    if (sha256(text) !== entry.sha256)
      throw new Error(`${entry.file}: the download differs from the checksum in sources.json`);
    writeFileSync(path.join(VENDOR_DIR, entry.file), text);
    console.log(`${entry.file}: downloaded`);
  }
}

const datas = [];
for (const entry of sources.files) {
  const source = readFileSync(path.join(VENDOR_DIR, entry.file), 'utf8');
  const data = convertPatternFile(sources, entry, source, parseTexPatterns);
  datas.push(data);
  writeFileSync(path.join(PATTERNS_DIR, `${entry.module}.json`), patternJson(data));
  console.log(
    `${entry.module}: ${data.patterns.split(' ').length} patterns, ` +
      `${data.exceptions ? data.exceptions.split(' ').length : 0} exceptions, ` +
      `min ${data.leftMin}/${data.rightMin}`
  );
}

writeFileSync(NOTICES_PATH, noticesMarkdown(sources, datas));
console.log('LICENSE.md: written');

// Format the JSON files as the repository's `bun run format` would.
execFileSync(
  path.resolve(import.meta.dirname, '../../node_modules/.bin/prettier'),
  ['--write', PATTERNS_DIR],
  {
    stdio: 'inherit',
  }
);
