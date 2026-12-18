# Integrate PDF conversion

The converter runs on Node.js and returns PDF bytes. Keep conversion on the server for browser applications. The package uses the EigenPal Pro License. Install the converter and its engine peer before using these examples:

```sh
npm install @docx-editor.dev/docx-to-pdf @docx-editor.dev/core
```

## Return a PDF response

A Node.js route can return the bytes in a web `Response`. This handler accepts raw DOCX bytes, not multipart form data:

```ts
import {
  exportPdf,
  ExportResourceError,
  PdfDocumentOpenError,
  PdfFidelityError,
  PdfOutputLimitError,
  PdfPageLimitError,
} from '@docx-editor.dev/docx-to-pdf';

export async function POST(request: Request): Promise<Response> {
  try {
    const source = new Uint8Array(await request.arrayBuffer());
    const result = await exportPdf(source, {
      signal: request.signal,
      timeoutMs: 30_000,
      maxPages: 100,
      maxOutputBytes: 16 * 1024 * 1024,
      useSystemFonts: false,
    });
    return new Response(new Uint8Array(result.bytes), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="document.pdf"',
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    if (error instanceof PdfDocumentOpenError) {
      return Response.json({ error: error.code }, { status: 422 });
    }
    if (error instanceof PdfFidelityError) {
      return Response.json({ error: error.code }, { status: 422 });
    }
    if (error instanceof PdfPageLimitError || error instanceof PdfOutputLimitError) {
      return Response.json({ error: error.code }, { status: 413 });
    }
    if (error instanceof ExportResourceError && error.code === 'timedOut') {
      return Response.json({ error: error.code }, { status: 504 });
    }
    throw error;
  }
}
```

Configure your server's request size limit before `request.arrayBuffer()` reads the body. The output byte limit does not limit uploaded bytes. Set a concurrency limit appropriate for your available memory.

To convert concurrent requests on worker threads, with a queue limit and hard deadlines, use a pool from `createPdfExportPool`. [Handle pool errors](scaling.md#handle-pool-errors) maps its errors, such as `PdfPoolQueueFullError`, to HTTP status codes.

## Next.js

Use `export const runtime = 'nodejs'` in the route file. Place the handler in `app/api/convert/route.ts`.

Keep the converter external so Node.js can load its worker and resolve its dependencies:

```js
// next.config.mjs
export default {
  serverExternalPackages: ['@docx-editor.dev/docx-to-pdf'],
};
```

For a standalone build, Next.js can omit the optional Chinese, Japanese, and Korean (CJK) font package. If you install `@docx-editor.dev/fonts-cjk`, include the entire package for your conversion route:

```js
// next.config.mjs
export default {
  output: 'standalone',
  serverExternalPackages: ['@docx-editor.dev/docx-to-pdf'],
  outputFileTracingIncludes: {
    '/api/convert': ['./node_modules/@docx-editor.dev/fonts-cjk/**/*'],
  },
};
```

Match the route and package path to your app. Keep the package metadata, runtime files, fonts, and licenses together. The converter loads the font package at runtime.

Test the standalone output outside your project so it cannot load missing files from your development dependencies. Convert a document with CJK text and set `useSystemFonts: false` and `fidelityPolicy: 'strict'`. If you use a worker pool, test that path too.

## Convert a batch

Process a batch sequentially when memory use matters more than throughput:

```ts
import { readFile, writeFile } from 'node:fs/promises';
import { exportPdf } from '@docx-editor.dev/docx-to-pdf';

for (const name of ['first', 'second']) {
  const source = await readFile(`${name}.docx`);
  const result = await exportPdf(source, { useSystemFonts: false });
  await writeFile(`${name}.pdf`, result.bytes);
}
```

The exporter disposes its document session after each call, including failed calls. For repeated exports or both formats from one layout, use [a reusable PDF session](markdown-contract.md#reuse-one-session).

To convert in parallel on worker threads, use `exportPdfBatch` or a pool from `createPdfExportPool`. See [PDF export speed and scaling](scaling.md#convert-a-batch).

## Runtime checks

From this repository, validate packed Node.js consumers with:

```sh
bun run build:pdf
bun run --filter '@docx-editor.dev/docx-to-markdown' build
bun run --filter '@docx-editor.dev/docx-to-pdf' check:consumer
```

The check installs local tarballs in a temporary directory outside the workspace. It compiles TypeScript consumers and runs conversion through the built package. This check needs registry access for external dependencies.
