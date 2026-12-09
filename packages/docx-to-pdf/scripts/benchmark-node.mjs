/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Run against the built Node package. Use --expose-gc for retained heap measurements.
import { readFile, writeFile } from 'node:fs/promises';
import { Session } from 'node:inspector/promises';
import { createHash } from 'node:crypto';
import { exportPdf } from '../dist/index.js';

const [path, count = '5', width = '1'] = process.argv.slice(2);
const runs = Number(count);
const concurrency = Number(width);
if (
  !path ||
  !Number.isSafeInteger(runs) ||
  runs < 1 ||
  !Number.isSafeInteger(concurrency) ||
  concurrency < 1
) {
  throw new Error(
    'Usage: node [--expose-gc] benchmark-node.mjs document.docx [runs] [concurrent exports]'
  );
}

const source = await readFile(path);
function outputMetrics(result) {
  return {
    ...result.timings,
    pages: result.pageCount,
    bytes: result.bytes.length,
    diagnostics: result.diagnostics,
    sha256: createHash('sha256').update(result.bytes).digest('hex'),
  };
}

async function measure() {
  const cpu = process.cpuUsage();
  const start = performance.now();
  const results =
    concurrency === 1
      ? [await exportPdf(source)]
      : await Promise.all(Array.from({ length: concurrency }, () => exportPdf(source)));
  const elapsedMs = performance.now() - start;
  const { user, system } = process.cpuUsage(cpu);
  const batch = { elapsedMs, cpuMs: (user + system) / 1000 };
  return concurrency === 1
    ? { ...batch, ...outputMetrics(results[0]) }
    : { ...batch, concurrency, outputs: results.map(outputMetrics) };
}

// Include temporary allocations in this optional profile. Ordinary V8 heap profiles
// can omit the objects a large export allocates and frees before the process exits.
const profilePath = process.env.DOCX_BENCH_HEAP_PROFILE;
const inspector = profilePath ? new Session() : undefined;
try {
  if (inspector) {
    inspector.connect();
    await inspector.post('HeapProfiler.startSampling', {
      samplingInterval: 65536,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
  }
  for (let run = 1; run <= runs; run++) {
    const metrics = await measure();
    if (global.gc) {
      await new Promise((resolve) => setImmediate(resolve));
      global.gc();
    }
    const memory = process.memoryUsage();
    console.log(
      JSON.stringify({
        run,
        ...metrics,
        peakRssKiB: process.resourceUsage().maxRSS,
        rssBytes: memory.rss,
        heapUsedBytes: memory.heapUsed,
        arrayBufferBytes: memory.arrayBuffers,
        forcedGc: Boolean(global.gc),
      })
    );
  }
  if (inspector) {
    const { profile } = await inspector.post('HeapProfiler.stopSampling');
    await writeFile(profilePath, JSON.stringify(profile));
  }
} finally {
  inspector?.disconnect();
}
