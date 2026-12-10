/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// No source file uses the PDF library's own PNG decoder. It decodes in synchronous JavaScript
// with many bytes per pixel, so a small file could hold the event loop and much memory. Every
// PNG goes through `embedPng` in `png-alpha.ts`, which the sources call as a plain function.
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SOURCES = new URL('../src/', import.meta.url).pathname;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(ts|mts|js|mjs)$/.test(entry.name) ? [path] : [];
  });
}

/** The code of a source file without its comments. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

test('no source file calls the PDF library PNG decoder', () => {
  const files = sourceFiles(SOURCES);
  expect(files.length).toBeGreaterThan(10);
  const uses: string[] = [];
  for (const file of files) {
    const text = code(readFileSync(file, 'utf8'));
    // A method access such as `doc.embedPng(` or `PDFDocument.prototype.embedPng`, or a
    // computed one. The module's own function is imported and called without a receiver.
    if (/\.\s*embedPng\b/.test(text) || /\[\s*['"`]embedPng['"`]\s*\]/.test(text))
      uses.push(file.slice(SOURCES.length));
  }
  expect(uses).toEqual([]);
});

test('the check finds a call to the PDF library PNG decoder', () => {
  expect(/\.\s*embedPng\b/.test(code('const image = await this.doc.embedPng(bytes);'))).toBe(true);
  expect(/\.\s*embedPng\b/.test(code('// doc.embedPng(bytes) in a comment'))).toBe(false);
  expect(/\.\s*embedPng\b/.test(code('return embedPng(doc, png, pause);'))).toBe(false);
});
