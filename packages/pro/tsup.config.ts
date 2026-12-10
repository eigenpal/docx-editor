import { readFile } from 'node:fs/promises';
import { defineConfig } from 'tsup';
import { withDeclarations } from '../../scripts/build-declarations.mjs';
import { addLicenseHeaders } from '../../scripts/license-banner.mjs';
import {
  assertPatternImports,
  writePatternModules,
} from '../../scripts/hyphenation/pattern-build.mjs';

const shared = {
  platform: 'browser' as const,
  format: ['cjs', 'esm'] as ('cjs' | 'esm')[],
  splitting: true,
  sourcemap: false,
  // The package `build` script empties `dist/` before tsup starts.
  clean: false,
  treeshake: true,
  minify: true,
  external: [
    '@docx-editor.dev/core',
    '@docx-editor.dev/core/collaboration',
    '@docx-editor.dev/core/layout',
    '@docx-editor.dev/core/store',
    '@docx-editor.dev/i18n',
    '@docx-editor.dev/react',
    '@docx-editor.dev/vue',
    'react',
    'react-dom',
    'vue',
    'yjs',
    'y-protocols',
    'y-protocols/awareness',
    'y-webrtc',
    '@hocuspocus/provider',
    // Loaded on first use by the metafile renderer, never bundled.
    'emf-converter',
  ],
};

const REACT_ENTRIES = {
  index: 'src/index.ts',
  'react/index': 'src/react/index.ts',
  'react/webrtc': 'src/react/webrtc.ts',
  'react/hocuspocus': 'src/react/hocuspocus.ts',
  'collaboration/index': 'src/collaboration/index.ts',
  'collaboration/webrtc': 'src/collaboration/webrtc.ts',
  'collaboration/hocuspocus': 'src/collaboration/hocuspocus.ts',
  'drawing/index': 'src/drawing/index.ts',
  'hyphenation/index': 'src/hyphenation/index.ts',
  // A module worker entry: no exports, so it has no declarations and no API report.
  'compare-worker': 'src/compare-worker.ts',
};

/**
 * The default compare worker names its sibling source file, `./compare-worker.ts`. In `dist/`
 * the worker is `compare-worker.js`, next to every chunk, so the built URL takes that name.
 */
const compareWorkerUrl = {
  name: 'compare-worker-url',
  setup(build: {
    onLoad(
      options: { filter: RegExp },
      callback: (args: { path: string }) => Promise<{ contents: string; loader: 'ts' }>
    ): void;
  }) {
    build.onLoad({ filter: /compare-worker-default\.ts$/ }, async (args) => {
      const source = await readFile(args.path, 'utf8');
      const contents = source.replace("'./compare-worker.ts'", "'./compare-worker.js'");
      if (contents === source) throw new Error('compare-worker-default.ts: worker URL not found');
      return { contents, loader: 'ts' };
    });
  },
};

/**
 * The hyphenation pattern data ships once, not in an ESM and a CJS chunk each. Each
 * `./patterns/<language>.json` import of `src/hyphenation/languages.ts` stays a dynamic import
 * of `./patterns/<language>.js`, a data module that `writePatternModules` writes next to the
 * chunk that imports it. Both builds load it with `import()`.
 */
const hyphenationPatterns = {
  name: 'hyphenation-patterns',
  setup(build: {
    onResolve(
      options: { filter: RegExp },
      callback: (args: { path: string; importer: string }) => { path: string; external: true }
    ): void;
  }) {
    // Any JSON import below a `patterns/` folder: only `languages.ts` may import pattern data,
    // or the data would be inlined into both formats under the Pro header.
    build.onResolve({ filter: /(^|\/)patterns\/[^/]+\.json$/ }, (args) => {
      if (!args.importer.replaceAll('\\', '/').endsWith('/src/hyphenation/languages.ts'))
        throw new Error(`${args.importer}: only languages.ts may import ${args.path}`);
      if (!/^\.\/patterns\/[a-z0-9-]+\.json$/.test(args.path))
        throw new Error(`languages.ts: unexpected pattern import ${args.path}`);
      return { path: args.path.replace(/\.json$/, '.js'), external: true };
    });
  },
};

const VUE_ENTRIES = {
  'vue/index': 'src/vue/index.ts',
  'vue/webrtc': 'src/vue/webrtc.ts',
  'vue/hocuspocus': 'src/vue/hocuspocus.ts',
};

// One build for every entry, so the entries share one copy of each module: the
// collaboration engine, which the React and Vue entries both reach, ships once per format.
// React's JSX runtime is the default; each Vue `.tsx` file names Vue's with a
// `@jsxImportSource` pragma, which esbuild reads per file. TypeScript cannot switch JSX
// modes per file, so the declarations come from two programs.
export default defineConfig(
  withDeclarations(import.meta.url, {
    // The pattern data modules first: they keep their own notice and get no Pro header. Then
    // every other script in dist/ opens with the license header.
    onSuccess: async () => {
      writePatternModules(new URL('./dist/', import.meta.url));
      assertPatternImports(new URL('./dist/', import.meta.url));
      await addLicenseHeaders(import.meta.url)();
    },
    ...shared,
    entry: { ...REACT_ENTRIES, ...VUE_ENTRIES },
    metafile: true,
    esbuildOptions(options) {
      options.jsx = 'automatic';
    },
    esbuildPlugins: [compareWorkerUrl, hyphenationPatterns],
    declarations: [
      { entry: REACT_ENTRIES },
      { entry: VUE_ENTRIES, compilerOptions: { jsx: 'preserve', jsxImportSource: 'vue' } },
    ],
  })
);
