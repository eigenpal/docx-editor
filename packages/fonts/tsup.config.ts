import { chmodSync, existsSync } from 'node:fs';
import { defineConfig } from 'tsup';
import { withDeclarations } from '../../scripts/build-declarations.mjs';

export default defineConfig(
  withDeclarations(import.meta.url, {
    // One entry per published subpath. Keep in step with `exports` in package.json.
    entry: {
      index: 'src/index.ts',
      emoji: 'src/emoji.ts',
      google: 'src/google-fonts.ts',
      'server/index': 'src/server/index.ts',
      'server/node': 'src/server/node.ts',
      // The `docx-editor-fonts` executable (`bin` in package.json). It has no declarations.
      cli: 'src/cli.ts',
    },
    declarations: [
      {
        entry: {
          index: 'src/index.ts',
          emoji: 'src/emoji.ts',
          google: 'src/google-fonts.ts',
          'server/index': 'src/server/index.ts',
          'server/node': 'src/server/node.ts',
        },
      },
    ],
    // `server/node` and the executable use Node built-ins. The browser entries and the
    // Web-standard `server` entry never import them; `check:consumer` asserts it.
    external: [/^node:/],
    removeNodeProtocol: false,
    platform: 'browser',
    format: ['cjs', 'esm'],
    splitting: true,
    sourcemap: false,
    clean: true,
    treeshake: true,
    minify: true,
    // The attribution generator reads `dist/metafile-*.json`. This package bundles no
    // third-party source (the TTFs ship as assets, under the OFL texts in `licenses/`),
    // so the notice it emits says exactly that.
    metafile: true,
    // The font files themselves are shipped as-is through `files`, not bundled:
    // this package resolves them at runtime from its own directory.
    // tsup marks a file with a shebang executable. CI moves `dist/` through an artifact,
    // which drops that bit, and `npm pack` records file modes, so the packed tarball would
    // differ between jobs. npm sets the mode of a `bin` file when it installs the package.
    onSuccess: async () => {
      for (const file of ['dist/cli.js', 'dist/cli.cjs']) {
        if (existsSync(file)) chmodSync(file, 0o644);
      }
    },
  })
);
