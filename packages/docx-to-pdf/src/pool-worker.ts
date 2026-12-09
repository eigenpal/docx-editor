/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The worker thread of a PDF export pool. It converts one document at a time.
import { parentPort, workerData } from 'node:worker_threads';
import { getHeapStatistics } from 'node:v8';
import { exportPdf } from './export-pdf.ts';
import { loadPoolOptionsModule, warmUpPdfExport } from './pool-setup.ts';
import {
  encodeError,
  retainedHeapBytes,
  type FromWorker,
  type ToWorker,
  type WorkerStart,
} from './pool-protocol.ts';
import type { PdfExportOptions, PdfExportResult } from './types.ts';

const port = parentPort;
if (!port) throw new Error('The PDF export pool worker must run as a worker thread');
const start = workerData as WorkerStart;

function send(message: FromWorker, transfer: ArrayBuffer[] = []): void {
  port!.postMessage(message, transfer);
}

/** The result as data that the structured clone accepts, with the PDF bytes moved, not copied. */
function sendResult(id: number, result: PdfExportResult, inputBytes: number): void {
  const buffer = result.bytes.buffer;
  const transfer = buffer instanceof ArrayBuffer ? [buffer] : [];
  // The output moves to the pool, so it does not count as heap that this worker keeps.
  const heapBytes = retainedHeapBytes(getHeapStatistics(), inputBytes + buffer.byteLength);
  try {
    send({ type: 'done', id, heapBytes, result }, transfer);
  } catch {
    // A font source can put a value in its report that cannot cross threads, such as a
    // function. Keep the report's data and drop that value.
    const fontResolution = JSON.parse(JSON.stringify(result.fontResolution));
    send({ type: 'done', id, heapBytes, result: { ...result, fontResolution } }, transfer);
  }
}

async function main(): Promise<void> {
  let base: PdfExportOptions;
  try {
    base = await loadPoolOptionsModule(start.optionsModule);
  } catch (error) {
    send({ type: 'failed', error: encodeError(error) });
    return;
  }
  // Warm-up uses the options of a document without its own options. It never rejects.
  if (start.warmUp) await warmUpPdfExport({ ...base, ...start.defaults });
  port!.on('message', (message: ToWorker) => {
    // The pool sends the next document only after this one completes.
    const inputBytes = message.source.byteLength;
    void exportPdf(message.source, { ...base, ...message.options }).then(
      (result) => sendResult(message.id, result, inputBytes),
      (error: unknown) =>
        send({
          type: 'done',
          id: message.id,
          heapBytes: retainedHeapBytes(getHeapStatistics(), inputBytes),
          error: encodeError(error),
        })
    );
  });
  send({ type: 'ready' });
}

void main();
