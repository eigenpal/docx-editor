/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { readFile, writeFile } from 'node:fs/promises';
import { Session } from 'node:inspector/promises';
import { exportPdf } from '../src/index.ts';

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('Provide an input DOCX and an output .cpuprofile file.');

const bytes = await readFile(input);
await exportPdf(bytes);
const inspector = new Session();
inspector.connect();
try {
  await inspector.post('Profiler.enable');
  await inspector.post('Profiler.start');
  const result = await exportPdf(bytes);
  const { profile } = await inspector.post('Profiler.stop');
  await writeFile(output, JSON.stringify(profile));
  console.log(result.pageCount);
} finally {
  inspector.disconnect();
}
