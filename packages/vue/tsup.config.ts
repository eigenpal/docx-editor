import { defineConfig } from 'tsup';
import { withDeclarations } from '../../scripts/build-declarations.mjs';

export default defineConfig(
  withDeclarations(import.meta.url, {
    entry: {
      index: 'src/index.ts',
      // Keep the full component out of applications that import only a composable.
      'document-source': 'src/editor/useDocxSource.ts',
      standalone: 'src/components/standalone.ts',
      'composed-editor': 'src/components/DocxEditor.tsx',
    },
    platform: 'browser',
    format: ['cjs', 'esm'],
    splitting: true,
    declarations: [{ entry: { index: 'src/index.ts' } }],
    sourcemap: false,
    clean: true,
    treeshake: true,
    minify: true,
    metafile: true,
    external: ['vue', '@docx-editor.dev/core', '@docx-editor.dev/i18n'],
    esbuildOptions(options) {
      options.jsx = 'automatic';
      options.jsxImportSource = 'vue';
    },
  })
);
