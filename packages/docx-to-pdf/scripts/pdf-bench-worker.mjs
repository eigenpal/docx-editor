/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// One measured process of `bun run bench:pdf`. It imports the package once, exports the same
// document `exports` times, writes the last PDF, and prints one JSON line. With `countWork`, it
// also counts work at public boundaries. The report does not use the times of that process.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import zlib from 'node:zlib';

const job = JSON.parse(process.argv[2]);

/**
 * The largest resident memory of this process since it started, in KiB. Linux `VmHWM` starts
 * again at exec. `maxRSS` can instead start from the size of the process that launched this one.
 */
function peakRssKiB() {
  if (process.platform !== 'linux') return process.resourceUsage().maxRSS;
  return Number(/^VmHWM:\s+(\d+) kB$/m.exec(readFileSync('/proc/self/status', 'utf8'))[1]);
}

const work = { compressions: 0, fontResolutions: 0 };
if (job.countWork) {
  for (const name of ['deflate', 'deflateSync']) {
    const original = zlib[name];
    zlib[name] = (...values) => {
      work.compressions++;
      return original(...values);
    };
  }
  // The package reads these functions as named imports.
  syncBuiltinESMExports();
}

const input = readFileSync(job.input);
const importStart = performance.now();
const { exportPdf } = await import(job.module);
const importMs = performance.now() - importStart;
const importPeakRssKiB = peakRssKiB();

const options = job.countWork
  ? { ...job.options, onFontResolution: () => work.fontResolutions++ }
  : job.options;

/**
 * Export once and return only the metrics. The PDF stays inside this call, so no earlier PDF is
 * in memory during the next export. The last call writes its PDF for the output checks.
 */
async function measureExport(last) {
  // A new copy for each export, as each server request has its own bytes.
  const source = new Uint8Array(input);
  Object.assign(work, { compressions: 0, fontResolutions: 0 });
  // The self-test repeats an export and discards the first result.
  if (job.repeatExport) await exportPdf(source, options);
  const start = performance.now();
  const { bytes, pageCount, timings, diagnostics } = await exportPdf(source, options);
  const totalMs = performance.now() - start;
  const peak = peakRssKiB();
  const counts = {};
  for (const { code } of diagnostics) counts[code] = (counts[code] ?? 0) + 1;
  if (last) writeFileSync(job.output, bytes);
  return {
    totalMs,
    ...timings,
    peakRssKiB: peak,
    pageCount,
    bytes: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    diagnostics: counts,
    ...(job.countWork ? { work: { ...work } } : {}),
  };
}

const exports = [];
try {
  while (exports.length < job.exports)
    exports.push(await measureExport(exports.length === job.exports - 1));
  console.log(JSON.stringify({ importMs, importPeakRssKiB, exports }));
} catch (error) {
  // Report the export that failed and its stable code, without a stack that names local paths.
  const { code = error?.name, message = String(error) } = error ?? {};
  console.log(JSON.stringify({ failure: { export: exports.length + 1, code, message } }));
  process.exitCode = 1;
}
