import { pdfExportPlugin } from '../shared/pdf-export-plugin';
import { defineConfig, type Plugin } from 'vite';
import { readFile } from 'node:fs/promises';
import vue from '@vitejs/plugin-vue';
import vueJsx from '@vitejs/plugin-vue-jsx';
import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';
import { stripUnexpandedTailwind } from '../shared/strip-unexpanded-tailwind';
import path from 'path';

const monorepoRoot = path.resolve(__dirname, '../..');

function canonicalFixturePlugin(): Plugin {
  const fixtures = new Map([
    ['/sample.docx', path.join(monorepoRoot, 'examples/vite/public/sample.docx')],
    [
      '/comprehensive-element-test.docx',
      path.join(monorepoRoot, 'e2e/fixtures/comprehensive-element-test.docx'),
    ],
    [
      '/harfbuzz-text-fidelity.docx',
      path.join(monorepoRoot, 'e2e/fixtures/harfbuzz-text-fidelity.docx'),
    ],
  ]);
  return {
    name: 'docx-editor-canonical-fixture',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ? req.url.split('?')[0]! : '';
        const devFixture =
          fixtures.get(url) ??
          (/^\/[\w.-]+\.docx$/.test(url)
            ? path.join(monorepoRoot, 'e2e/fixtures', path.basename(url))
            : undefined);
        const source = devFixture;
        if (!source) return next();
        readFile(source)
          .then((bytes) => {
            res.setHeader(
              'Content-Type',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            );
            res.end(bytes);
          })
          .catch(() => next());
      });
    },
    async generateBundle() {
      for (const [url, source] of fixtures) {
        this.emitFile({
          type: 'asset',
          fileName: url.slice(1),
          source: await readFile(source),
        });
      }
    },
  };
}

const usePublished = process.env.USE_PUBLISHED_PACKAGES === 'true';

export default defineConfig({
  base: process.env.VITE_BASE_PATH ?? '/',
  plugins: [vue(), vueJsx(), canonicalFixturePlugin(), pdfExportPlugin()],
  define: {
    __ENABLE_FRAMEWORK_SWITCHER__: JSON.stringify(process.env.ENABLE_FRAMEWORK_SWITCHER === 'true'),
  },
  root: __dirname,
  resolve: {
    alias: usePublished
      ? [
          {
            find: /^@docx-editor\.dev\/vue$/,
            replacement: path.join(monorepoRoot, 'packages/vue/dist/index.js'),
          },
          {
            find: '@docx-editor.dev/pro/vue/hocuspocus',
            replacement: path.join(monorepoRoot, 'packages/pro/dist/vue/hocuspocus.js'),
          },
          {
            find: '@docx-editor.dev/pro/vue',
            replacement: path.join(monorepoRoot, 'packages/pro/dist/vue/index.js'),
          },
          // The shared language and export controls cannot see this app's workspace links.
          {
            find: /^@docx-editor\.dev\/i18n\/([a-zA-Z-]+)$/,
            replacement: `${path.join(monorepoRoot, 'packages/i18n/dist')}/$1.mjs`,
          },
          {
            find: /^@docx-editor\.dev\/i18n$/,
            replacement: path.join(monorepoRoot, 'packages/i18n/dist/index.mjs'),
          },
          {
            find: /^@docx-editor\.dev\/docx-to-markdown$/,
            replacement: path.join(monorepoRoot, 'packages/docx-to-markdown/dist/index.js'),
          },
        ]
      : [
          {
            find: /^@docx-editor\.dev\/docx-to-markdown$/,
            replacement: path.join(monorepoRoot, 'packages/docx-to-markdown/src/index.ts'),
          },
          {
            find: /^@docx-editor\.dev\/core$/,
            replacement: path.join(monorepoRoot, 'packages/core/src/index.ts'),
          },
          {
            find: '@docx-editor.dev/vue/styles.css',
            replacement: path.join(monorepoRoot, 'packages/vue/src/styles/editor.css'),
          },
          {
            find: /^@docx-editor\.dev\/vue$/,
            replacement: path.join(monorepoRoot, 'packages/vue/src/index.ts'),
          },
          // `packages/vue/src/styles/editor.css` imports core's stylesheet by package
          // specifier, which the export map points at `dist/`. Without this the demo
          // cannot build until `build:packages` has run, so a source-only check fails on
          // a clean checkout. The React demo sidesteps it by importing core's stylesheet
          // from source with a relative path in its own `styles.css`.
          {
            find: '@docx-editor.dev/core/styles/editor.css',
            replacement: path.join(monorepoRoot, 'packages/core/src/styles/editor.css'),
          },
          {
            find: '@docx-editor.dev/core/editor',
            replacement: path.join(monorepoRoot, 'packages/core/src/editor/index.ts'),
          },
          {
            find: '@docx-editor.dev/core/collaboration/replication',
            replacement: path.join(monorepoRoot, 'packages/core/src/collaboration/replication.ts'),
          },
          {
            find: /^@docx-editor\.dev\/core\/(automation|binding|collaboration|export|layout|output|store|sync|clients|server)$/,
            replacement: path.join(monorepoRoot, 'packages/core/src/$1/index.ts'),
          },
          {
            find: /^@docx-editor\.dev\/core\/contracts\/(.+)$/,
            replacement: path.join(monorepoRoot, 'packages/core/src/contracts/$1.ts'),
          },
          {
            find: '@docx-editor.dev/pro/collaboration/webrtc',
            replacement: path.join(monorepoRoot, 'packages/pro/src/collaboration/webrtc.ts'),
          },
          {
            find: '@docx-editor.dev/pro/collaboration/hocuspocus',
            replacement: path.join(monorepoRoot, 'packages/pro/src/collaboration/hocuspocus.ts'),
          },
          {
            find: '@docx-editor.dev/pro/collaboration',
            replacement: path.join(monorepoRoot, 'packages/pro/src/collaboration/index.ts'),
          },
          {
            find: '@docx-editor.dev/pro/drawing',
            replacement: path.join(monorepoRoot, 'packages/pro/src/drawing/index.ts'),
          },
          {
            find: '@docx-editor.dev/pro/hyphenation',
            replacement: path.join(monorepoRoot, 'packages/pro/src/hyphenation/index.ts'),
          },
          // The pattern data of one language, such as `en` or `en-gb`, from the generated JSON file.
          {
            find: /^@docx-editor\.dev\/hyphenation-patterns\/([a-z-]+)$/,
            replacement: `${path.join(monorepoRoot, 'packages/hyphenation-patterns/src')}/$1.json`,
          },
          {
            find: '@docx-editor.dev/pro/vue/webrtc',
            replacement: path.join(monorepoRoot, 'packages/pro/src/vue/webrtc.ts'),
          },
          {
            find: '@docx-editor.dev/pro/vue/hocuspocus',
            replacement: path.join(monorepoRoot, 'packages/pro/src/vue/hocuspocus.ts'),
          },
          {
            find: '@docx-editor.dev/pro/vue',
            replacement: path.join(monorepoRoot, 'packages/pro/src/vue/index.ts'),
          },
          {
            find: '@docx-editor.dev/pro',
            replacement: path.join(monorepoRoot, 'packages/pro/src/index.ts'),
          },
          {
            find: '@docx-editor.dev/fonts/emoji',
            replacement: path.join(monorepoRoot, 'packages/fonts/src/emoji.ts'),
          },
          {
            find: '@docx-editor.dev/fonts/google',
            replacement: path.join(monorepoRoot, 'packages/fonts/src/google-fonts.ts'),
          },
          {
            find: /^@docx-editor\.dev\/fonts$/,
            replacement: path.join(monorepoRoot, 'packages/fonts/src/index.ts'),
          },
          {
            find: /^@docx-editor\.dev\/i18n\/([a-zA-Z-]+)$/,
            replacement: `${path.join(monorepoRoot, 'packages/i18n/src')}/$1.ts`,
          },
          {
            find: /^@docx-editor\.dev\/i18n$/,
            replacement: path.join(monorepoRoot, 'packages/i18n/src/index.ts'),
          },
        ],
  },
  css: {
    postcss: {
      plugins: [
        tailwindcss({ config: path.join(monorepoRoot, 'tailwind.config.js') }),
        autoprefixer(),
        stripUnexpandedTailwind,
      ],
    },
  },
  server: {
    port: 5174,
    open: false,
  },
  build: {
    outDir: 'dist',
  },
});
