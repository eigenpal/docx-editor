/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { getHeapStatistics } from 'node:v8';

const [file, option] = process.argv.slice(2);
if (!file || (option && option !== '--collect') || !global.gc) {
  throw new Error('Use node --expose-gc benchmark-stage-memory.mjs document.docx [--collect]');
}

function measure(stage) {
  console.log(
    JSON.stringify({
      stage,
      ...process.memoryUsage(),
      physicalHeap: getHeapStatistics().total_physical_size,
      peakKiB: process.resourceUsage().maxRSS,
    })
  );
  const directory = process.env.DOCX_BENCH_VMMAP_DIR;
  if (directory) {
    const snapshot = execFileSync('vmmap', ['-summary', String(process.pid)]);
    writeFileSync(join(directory, stage + '.txt'), snapshot);
  }
}

measure('startup');
const { openDocumentForExport, exportPdfFrom } = await import('../dist/index.js');
measure('imported');
const bytes = readFileSync(file);
async function convert() {
  const opened = await openDocumentForExport(bytes);
  if (!opened.ok) throw new Error(opened.reason);
  try {
    if (option) global.gc();
    measure('open');
    await opened.session.layout();
    if (option) global.gc();
    measure('layout');
    await exportPdfFrom(opened.session);
    measure('pdf');
  } finally {
    opened.session.dispose();
  }
}
await convert();
measure('disposed');
for (let i = 0; i < 3; i++) {
  await setTimeout(200);
  global.gc();
}
measure('collected');
await setTimeout(1500);
measure('idle');
