import { parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { localEmojiFonts } from '@docx-editor.dev/fonts/server/node';
import { exportPdf } from '@docx-editor.dev/docx-to-pdf';
import { installHyphenation } from '@docx-editor.dev/pro/hyphenation';

// The exporter installs no hyphenation of its own. The example passes the workspace pattern
// files, so documents that turn on automatic hyphenation hyphenate their Danish, German, and
// Norwegian text.
const norwegian = () => import('@docx-editor.dev/hyphenation-patterns/no');
void installHyphenation({
  patterns: {
    da: () => import('@docx-editor.dev/hyphenation-patterns/da'),
    de: () => import('@docx-editor.dev/hyphenation-patterns/de'),
    nb: norwegian,
    nn: norwegian,
    no: norwegian,
  },
});
// Static imports have finished: startup ends exactly where export begins.
parentPort.postMessage({ type: 'ready' });
const generationStarted = performance.now();
try {
  const result = await exportPdf(new Uint8Array(workerData.bytes), {
    ...workerData.options,
    fallbackFonts: localEmojiFonts(
      fileURLToPath(new URL('../../.cache/pdf/emoji/', import.meta.url))
    ),
  });
  parentPort.postMessage(
    {
      ok: true,
      bytes: result.bytes,
      pageCount: result.pageCount,
      diagnostics: result.diagnostics,
      generationMs: performance.now() - generationStarted,
    },
    [result.bytes.buffer]
  );
} catch (error) {
  parentPort.postMessage({
    ok: false,
    error: error.name,
    message: error.message,
    diagnostics: error.diagnostics ?? [],
  });
}
