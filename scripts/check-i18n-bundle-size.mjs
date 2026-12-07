#!/usr/bin/env node
// Guards the per-locale i18n bundle promise: each `@docx-editor.dev/i18n/<code>`
// subpath ships only that locale's JSON, so dynamic-locale apps code-split
// cleanly.
//
// If a contributor ever adds a value import from `./index` to a per-locale
// `src/<code>.ts` (e.g. `import { deepMerge } from './index'`), tree-shaking
// breaks and the per-locale dist balloons toward the full ~220 KB root bundle.
// This check fails loudly when that happens.
//
// Run after `bun run --filter '@docx-editor.dev/i18n' build`.
// Wired into CI in `.github/workflows/ci.yml`.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLocaleCodes } from '../packages/i18n/locale-files.mjs';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const i18nDir = join(__dirname, '..', 'packages', 'i18n');
const i18nDist = join(i18nDir, 'dist');

// Each per-locale bundle is its own strings plus a small, fixed wrapper (about
// 9 KB). The limit follows the locale's compact JSON size, so a locale can grow
// (Devanagari takes three bytes per character in UTF-8) without a fixed cap
// failing. A tree-shake regression pulls the whole locale map and helpers
// (over 1 MB) into every per-locale bundle, far past this allowance.
const WRAPPER_ALLOWANCE = 32 * 1024;

/** The locale's strings as the bundler writes them: compact JSON. */
const compactJsonBytes = (code) =>
  Buffer.byteLength(
    JSON.stringify(JSON.parse(readFileSync(join(i18nDir, `${code}.json`), 'utf8')))
  );

const codes = readLocaleCodes(i18nDir);
if (codes.length === 0) {
  console.error('No locale JSONs found in packages/i18n/.');
  process.exit(1);
}

const errors = [];
const rows = [];

for (const code of codes) {
  const limit = compactJsonBytes(code) + WRAPPER_ALLOWANCE;
  for (const ext of ['mjs', 'js']) {
    const file = `${code}.${ext}`;
    const path = join(i18nDist, file);
    if (!existsSync(path)) {
      errors.push(
        `✗ ${file} missing in dist/ — did \`bun run --filter '@docx-editor.dev/i18n' build\` complete?`
      );
      continue;
    }
    const size = statSync(path).size;
    rows.push({ file, size, limit, ok: size <= limit });
    if (size > limit) {
      errors.push(
        `✗ ${file} = ${(size / 1024).toFixed(1)} KB (limit ${(limit / 1024).toFixed(1)} KB: its strings plus ${WRAPPER_ALLOWANCE / 1024} KB)`
      );
    }
  }
}

for (const r of rows) {
  const mark = r.ok ? '✓' : '✗';
  console.log(
    `${mark} ${r.file.padEnd(14)} ${(r.size / 1024).toFixed(1)} KB (limit ${(r.limit / 1024).toFixed(1)} KB)`
  );
}

if (errors.length > 0) {
  console.error('\nPer-locale i18n bundle size exceeded:');
  for (const e of errors) console.error(`  ${e}`);
  console.error('\nLikely cause: a value-position import from `./index` leaked into a');
  console.error('per-locale `src/<code>.ts` source. Each per-locale subpath must');
  console.error('ship only its JSON. Type-only imports (`import type`) are fine —');
  console.error('they erase at build. Value imports do not, and they pull the full');
  console.error('locale map + helpers (deepMerge, createT) into every per-locale bundle.');
  process.exit(1);
}

console.log(
  `\nAll ${rows.length} per-locale bundles hold only their own strings (allowance ${WRAPPER_ALLOWANCE / 1024} KB).`
);
