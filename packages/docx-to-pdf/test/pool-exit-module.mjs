/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// An options module for the pool tests that stops its worker thread.
// `?onload` stops the thread while it loads. `?channel=<name>` stops it on a message there.
// The query comes from the pool's `optionsModule`, because Bun leaves it out of `import.meta.url`.
import { workerData } from 'node:worker_threads';

const query = new URL(workerData.optionsModule).searchParams;
if (query.has('onload')) process.exit(3);
const name = query.get('channel');
if (name) {
  const channel = new BroadcastChannel(name);
  channel.onmessage = () => process.exit(3);
  channel.unref?.();
}
export default { useSystemFonts: false };
