/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Run on macOS or Linux. Sample the workers from the parent while their event loops are busy.
import { execFile, fork } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';

const [path, widthArg = '2', countArg = '8'] = process.argv.slice(2);
const width = Number(widthArg);
const count = Number(countArg);
if (
  !path ||
  !Number.isSafeInteger(width) ||
  !Number.isSafeInteger(count) ||
  width < 1 ||
  count < width ||
  count % width !== 0
) {
  throw new Error('Usage: benchmark-pool.mjs document.docx [workers] [jobs divisible by workers]');
}

if (process.send) {
  const { exportPdf } = await import('../dist/index.js');
  const source = await readFile(path);
  await exportPdf(source);
  process.on('message', async () => {
    const times = [];
    for (let i = 0; i < count / width; i++) {
      const start = performance.now();
      await exportPdf(source);
      times.push(performance.now() - start);
    }
    process.send(times, () => process.disconnect());
  });
  process.send('ready');
} else {
  const children = Array.from({ length: width }, () =>
    fork(new URL(import.meta.url), process.argv.slice(2))
  );
  const pids = children.map((child) => child.pid).join(',');
  const ps = promisify(execFile);
  let peakRssKiB = 0;
  let sampling = false;
  const timer = setInterval(async () => {
    if (sampling) return;
    sampling = true;
    try {
      const { stdout } = await ps('ps', ['-o', 'rss=', '-p', pids]);
      const combined = stdout
        .trim()
        .split(/\s+/)
        .reduce((sum, value) => sum + Number(value), 0);
      peakRssKiB = Math.max(peakRssKiB, combined);
    } catch (error) {
      // ps exits with status 1 when the last measured process has exited.
      if (error.code !== 1) console.error(error.message);
    } finally {
      sampling = false;
    }
  }, 250);
  let start;
  let ready = 0;
  try {
    const finished = children.map(
      (child) =>
        new Promise((resolve, reject) => {
          child.on('error', reject);
          child.on('exit', (code) =>
            reject(new Error('Worker exited before its result, code ' + code))
          );
          child.on('message', (message) => {
            if (message !== 'ready') resolve(message);
            else if (++ready === width) {
              start = performance.now();
              for (const worker of children) worker.send('run');
            }
          });
        })
    );
    const timesMs = (await Promise.all(finished)).flat();
    const seconds = (performance.now() - start) / 1000;
    console.log(
      JSON.stringify({
        width,
        count,
        seconds,
        documentsPerSecond: count / seconds,
        timesMs,
        peakRssKiB,
      })
    );
  } finally {
    clearInterval(timer);
    for (const child of children) child.kill();
  }
}
