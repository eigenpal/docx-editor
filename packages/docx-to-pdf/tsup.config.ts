import { readFileSync, rmSync } from 'node:fs';
import { defineConfig } from 'tsup';
import { withDeclarations } from '../../scripts/build-declarations.mjs';
import { addLicenseHeaders } from '../../scripts/license-banner.mjs';
const { version } = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8')
) as { version: string };
export default defineConfig(
  withDeclarations(import.meta.url, {
    // Every script in dist/ opens with the license header.
    onSuccess: async () => {
      // CommonJS output cannot share code between entries, so its worker would hold a second
      // copy of the conversion code. The CommonJS build of the pool starts the ES module worker.
      rmSync(new URL('./dist/pool-worker.cjs', import.meta.url), { force: true });
      await addLicenseHeaders(import.meta.url)();
    },
    // The pool starts `pool-worker` as a worker thread, so it is a file of its own.
    entry: ['src/index.ts', 'src/pool-worker.ts'],
    platform: 'node',
    format: ['esm', 'cjs'],
    declarations: {
      banner: '/// <reference lib="dom" />',
      // fontkit ships no types; this file declares the part the package uses.
      ambient: ['src/fontkit.d.ts'],
    },
    clean: true,
    metafile: true,
    // The PDF Producer names the release that wrote the file.
    define: { __DOCX_TO_PDF_VERSION__: JSON.stringify(version) },
    external: [/^@docx-editor\.dev\//, 'pdf-lib', 'fontkit'],
  })
);
