#!/usr/bin/env bun
// Generate the hyphenation pattern data of `packages/pro/src/hyphenation/patterns/` from the
// unchanged hyph-utf8 files in `packages/pro/vendor/hyphenation/`.
//
// Each pattern file has its own license, and the EigenPal Pro License does not apply to it. Add
// a language only when its file is under a permissive license, such as MIT, that lets the data
// ship inside the Pro package with its notice. Do not add a file whose only license is a copyleft
// or LaTeX Project Public License. See `packages/pro/vendor/hyphenation/README.md`.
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
    const response = await fetch(rawUrl(sources, entry.file));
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
console.log('licenses/hyphenation.md: written');

// Format the JSON files as the repository's `bun run format` would.
execFileSync(
  path.resolve(import.meta.dirname, '../../node_modules/.bin/prettier'),
  ['--write', PATTERNS_DIR],
  {
    stdio: 'inherit',
  }
);
