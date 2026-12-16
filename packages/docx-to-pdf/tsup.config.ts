import { readFileSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { defineConfig } from 'tsup';
import { withDeclarations } from '../../scripts/build-declarations.mjs';
import { addLicenseHeaders } from '../../scripts/license-banner.mjs';
const { version } = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8')
) as { version: string };
/**
 * Rewrites the pool's worker URL for each format. The source names `./pool-worker.ts`. The ESM
 * build names `./pool-worker.js` beside `import.meta.url`. The CommonJS build has an empty
 * `import.meta`, so it names the same file beside its own `__filename`. Each build keeps only its
 * own literal form: Next.js Turbopack resolves every `new URL()` it finds, dead branches included,
 * and any computed form sent it into the declaration files. 2.45.0 shipped one and broke
 * `next build` for consumers.
 */
const poolWorkerUrl = {
  name: 'pool-worker-url',
  setup(build: {
    initialOptions: { format?: string };
    onLoad(
      options: { filter: RegExp },
      callback: (args: { path: string }) => Promise<{ contents: string; loader: 'ts' }>
    ): void;
  }) {
    const from = "new URL('./pool-worker.ts', import.meta.url)";
    const to =
      build.initialOptions.format === 'cjs'
        ? "new URL('./pool-worker.js', require('node:url').pathToFileURL(__filename))"
        : "new URL('./pool-worker.js', import.meta.url)";
    build.onLoad({ filter: /[\\/]src[\\/]pool\.ts$/ }, async (args) => {
      const source = await readFile(args.path, 'utf8');
      if (source.split(from).length !== 2) throw new Error('pool.ts: worker URL not found');
      return { contents: source.replace(from, to), loader: 'ts' };
    });
  },
};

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
    esbuildPlugins: [poolWorkerUrl],
    external: [/^@docx-editor\.dev\//, 'pdf-lib', 'fontkit'],
  })
);
