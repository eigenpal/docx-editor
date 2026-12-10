/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A script for the pool tests: `await pool.ready()` must keep the process alive while the pool
// waits to start a worker again. The workers of this pool never start.
import { createPdfExportPool } from '../src/index.ts';

const pool = createPdfExportPool({
  workers: 1,
  optionsModule: new URL('./pool-exit-module.mjs?onload', import.meta.url),
});
try {
  await pool.ready();
  console.log('ready resolved');
} catch (error) {
  console.log(`ready rejected: ${error.cause?.reason}`);
}
