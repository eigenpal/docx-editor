/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// An options module for the pool tests that posts values that are not pool messages.
import { parentPort } from 'node:worker_threads';

for (const message of [
  null,
  'text',
  { type: 'unknown' },
  { type: 'done' },
  { type: 'done', id: 0, heapBytes: 0 },
  { type: 'done', id: 0, heapBytes: 0, error: { kind: 'fidelity' } },
  { type: 'failed' },
])
  parentPort?.postMessage(message);
export default { useSystemFonts: false };
