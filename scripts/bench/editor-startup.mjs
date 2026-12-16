// Run from the repository root after bun run build:packages.
import { blankDocumentBytes } from '@docx-editor.dev/core';
import { chromium } from '@playwright/test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { build } from 'vite';
import { editorOutput } from '../../examples/shared/editor-chunks.mjs';

const runs = Number(process.argv[2] ?? 5);
if (!Number.isSafeInteger(runs) || runs < 1) throw new Error('Expected a positive run count');
const slowdown = Number(process.argv[3] ?? 1);
if (!Number.isFinite(slowdown) || slowdown < 1)
  throw new Error('Expected a CPU slowdown of at least 1');
const fixture = process.argv[4] ?? 'blank';
if (fixture !== 'blank' && fixture !== 'sample') throw new Error('Expected blank or sample');
const mbps = Number(process.argv[5] ?? 0);
if (!Number.isFinite(mbps) || mbps < 0) throw new Error('Expected a non-negative download rate');
const sample =
  fixture === 'sample'
    ? await readFile('e2e/fixtures/comprehensive-element-test.docx', 'base64')
    : null;
const mounts = {
  core: `const editor = createDocxEditor({ document: props.document });
    editor.attach(root);
    props.onReady(editor);`,
  react: `import { createElement } from 'react';
    import { createRoot } from 'react-dom/client';
    import { DocxEditor } from '@docx-editor.dev/react';
    createRoot(root).render(createElement(DocxEditor, props));`,
  vue: `import { createApp } from 'vue';
    import { DocxEditor } from '@docx-editor.dev/vue';
    createApp(DocxEditor, props).mount(root);`,
};

// Keep the app and its document source on the initial route. Only opening the
// editor should request the full component, even when both share one package.
const routes = {
  core: `import { customFonts, blankDocumentBytes } from '@docx-editor.dev/core';
    const bytes = blankDocumentBytes();
    const fonts = customFonts({ sources: [] });
    window.openEditor = async () => {
      const { default: createDocxEditor } = await import('editor-route');
      const editor = createDocxEditor({ document: bytes, fonts });
      editor.attach(root);
      onReady(editor);
    };`,
  react: `import { createElement as h, useEffect, useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { useDocxSource } from '@docx-editor.dev/react';
    function App() {
      const { document, error } = useDocxSource('/example.docx');
      const [module, setModule] = useState(null);
      useEffect(() => { void import('editor-route').then(setModule); }, []);
      if (error) throw error;
      return module ? h(module.default, { document, onReady }) : h('p', { role: 'status' }, 'Loading');
    }
    window.openEditor = () => createRoot(root).render(h(App));`,
  vue: `import { createApp, defineAsyncComponent, h } from 'vue';
    import { useDocxSource } from '@docx-editor.dev/vue';
    const Page = defineAsyncComponent({
      loader: () => import('editor-route'),
      loadingComponent: () => h('p', { role: 'status' }, 'Loading'),
      delay: 0,
    });
    window.openEditor = () => {
      createApp({ setup() {
        const { document, error } = useDocxSource('/example.docx');
        return () => {
          if (error.value) throw error.value;
          return h(Page, { document: document.value, onReady });
        };
      }}).mount(root);
    };`,
};

// Exercise the common case where the editor component also imports hooks.
// Re-exporting DocxEditor alone can hide a shared entry that pulls in the engine.
const editorRoutes = {
  core: `export { createDocxEditor as default } from '@docx-editor.dev/core';`,
  react: `import { createElement } from 'react';
    import { DocxEditor, useFonts } from '@docx-editor.dev/react';
    export default function EditorPage(props) {
      return createElement(DocxEditor, { ...props, fonts: useFonts({ sources: [] }) });
    }`,
  vue: `import { h } from 'vue';
    import { DocxEditor, useFonts } from '@docx-editor.dev/vue';
    export default {
      inheritAttrs: false,
      setup(_, { attrs }) {
        const fonts = useFonts({ sources: [] });
        return () => h(DocxEditor, { ...attrs, fonts });
      }
    };`,
};

async function bundle(name, splitRoute, parallel) {
  // Resolve the published entries even if the workspace maps imports to TypeScript sources.
  const entries = new Map();
  for (const pkg of new Set(['core', name])) {
    const dir = resolve('packages', pkg);
    const manifest = JSON.parse(await readFile(resolve(dir, 'package.json'), 'utf8'));
    for (const [subpath, target] of Object.entries(manifest.exports)) {
      if (target.import) entries.set(manifest.name + subpath.slice(1), resolve(dir, target.import));
    }
  }
  const input = resolve('editor-startup.js');
  const { output } = await build({
    configFile: false,
    publicDir: false,
    logLevel: 'error',
    plugins: [
      {
        name: 'editor-startup',
        enforce: 'pre',
        resolveId(id) {
          if (id === input || id === 'editor-route') return id;
          const path = entries.get(id);
          if (path) return this.resolve(path, undefined, { skipSelf: true });
        },
        load(id) {
          if (id === 'editor-route') return editorRoutes[name];
          if (id !== input) return;
          const setup = `window.loadedAt = performance.now();
            const root = document.querySelector('main');
            function onReady(editor) {
              window.editor = editor;
              requestAnimationFrame(function firstEditableFrame() {
                const snapshot = editor.snapshot();
                const page = root.querySelector('.docx-page');
                if (snapshot.isOpening || !page?.getBoundingClientRect().height ||
                    root.querySelector('.docx-editor__loading[role="status"]') ||
                    ${name !== 'core'} && !root.querySelector('.docx-toolbar')?.getBoundingClientRect().height ||
                    ${!!sample && !splitRoute} && !page.querySelector('[data-paragraph-id][data-start]')?.getBoundingClientRect().height) {
                  requestAnimationFrame(firstEditableFrame);
                  return;
                }
                window.readyAt = performance.now();
                window.firstPages = snapshot.page.total;
                function finishLayout() {
                  if (document.querySelector('[data-docx-layout-pending], [data-docx-opening-preview]')) {
                    requestAnimationFrame(finishLayout);
                    return;
                  }
                  window.settledAt = performance.now();
                  window.finalPages = editor.snapshot().page.total;
                }
                finishLayout();
              });
            }`;
          if (splitRoute) return `${setup}\n${routes[name]}`;
          return `import { createDocxEditor, blankDocumentBytes } from '@docx-editor.dev/core';
            ${setup}
            const props = { document: ${sample ? 'window.sampleBytes' : 'blankDocumentBytes()'}, onReady };
            ${mounts[name]}`;
        },
      },
    ],
    build: { write: false, rolldownOptions: { input, ...(parallel && { output: editorOutput }) } },
  });
  const entry = output.find((file) => file.type === 'chunk' && file.isEntry);
  const files = new Map(output.map((file) => ['/' + file.fileName, file]));
  const initial = new Set();
  function visit(chunk) {
    if (initial.has(chunk)) return;
    initial.add(chunk);
    for (const path of chunk.imports) visit(files.get('/' + path));
  }
  visit(entry);
  const assets = new Map();
  function add(url, type, content) {
    assets.set(url, { type, bytes: gzipSync(content) });
  }
  for (const [url, file] of files) {
    if (file.type === 'chunk') add(url, 'text/javascript', file.code);
    else
      add(
        url,
        url.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream',
        file.source
      );
  }
  let gzip = 0;
  let largestScript = 0;
  for (const chunk of initial) {
    gzip += assets.get('/' + chunk.fileName).bytes.length;
    largestScript = Math.max(largestScript, Buffer.byteLength(chunk.code));
    if (Object.keys(chunk.modules).some((path) => path.includes('/prosemirror-'))) {
      throw new Error('The paginated editor loaded a ProseMirror projection');
    }
    if (Object.keys(chunk.modules).some((path) => path.includes('@radix-ui/react-select/'))) {
      throw new Error('Standalone React toolbar pickers reached the default editor');
    }
  }
  // A route that drags the full editor into the initial download costs over 1 MB.
  if (splitRoute && !entry.dynamicImports.length)
    throw new Error(`${name} did not split the editor route`);
  if (splitRoute && gzip > 100 * 1024)
    throw new Error(`${name} initial route loads ${gzip} gzip bytes`);
  if (parallel && largestScript > 2 * 1024 * 1024)
    throw new Error(`${name} combined engine chunks into a ${largestScript}-byte script`);
  // Match Vite's production HTML. A static dependency should start downloading
  // with the entry script, without an extra round trip to discover its URL.
  const preloads = [...initial]
    .filter((chunk) => chunk !== entry)
    .map((chunk) => `<link rel="modulepreload" href="/${chunk.fileName}">`)
    .join('');
  add(
    '/',
    'text/html',
    `<!doctype html><link rel="icon" href="data:,">
    <link rel="stylesheet" href="/editor.css">${preloads}
    <main style="height:850px"></main><script type="module" src="/${entry.fileName}"></script>`
  );
  add('/editor.css', 'text/css', css);
  return { name, assets, gzip, splitRoute, chunks: initial.size, largestScript };
}

// Do not make startup look faster by moving expensive work onto the first click.
async function openFontMenu(page) {
  const trigger = page.locator('.docx-toolbar__font-family-trigger');
  await trigger.focus();
  const elapsed = await trigger.evaluate(async (button) => {
    const start = performance.now();
    button.click();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const option = document.querySelector('.docx-toolbar__font-options [role="option"]');
    if (!option?.getBoundingClientRect().height)
      throw new Error('The first frame of the font menu has no visible options');
    return performance.now() - start;
  });
  await page.keyboard.press('Escape');
  await page.locator('.docx-toolbar__font-options').waitFor({ state: 'hidden' });
  return elapsed;
}

const css = await readFile('packages/core/dist/editor.css');
const bytes = Buffer.from(blankDocumentBytes());
// Serve compressed bytes on loopback. Sending multi-megabyte strings over
// Playwright's control connection distorts both transfer and script streaming.
async function measure(browser, { name, assets, splitRoute }) {
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  let deliver;
  const documentReady = new Promise((resolve) => {
    deliver = resolve;
  });
  const server = createServer(async (req, res) => {
    if (req.url === '/example.docx') {
      await documentReady;
      res.end(bytes);
      return;
    }
    const asset = assets.get(req.url);
    if (!asset) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': asset.type,
      'Content-Encoding': 'gzip',
      'Content-Length': asset.bytes.length,
      'Cache-Control': 'no-store',
    });
    res.end(asset.bytes);
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    if (slowdown !== 1 || mbps) {
      const session = await page.context().newCDPSession(page);
      if (slowdown !== 1) await session.send('Emulation.setCPUThrottlingRate', { rate: slowdown });
      if (mbps)
        await session.send('Network.emulateNetworkConditions', {
          offline: false,
          latency: 35,
          downloadThroughput: mbps * 125000,
          uploadThroughput: 2000000,
        });
    }
    const errors = [];
    page.on('pageerror', (error) => errors.push(error));
    // Keep the DOCX out of the JavaScript size measurement. The route check
    // always uses the same blank document, including its delayed response.
    if (sample && !splitRoute) {
      await page.addInitScript((data) => {
        window.sampleBytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      }, sample);
    }
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    if (splitRoute) {
      await page.evaluate(async () => {
        if (typeof window.openEditor !== 'function' || window.editor)
          throw new Error('Invalid initial route');
        await window.openEditor();
      });
    }
    if (splitRoute && name !== 'core') {
      const loading = page.locator('.docx-editor__loading[role="status"]');
      await loading.waitFor({ state: 'visible' });
      await page.locator('.docx-toolbar').waitFor({ state: 'visible' });
      deliver();
      await loading.waitFor({ state: 'hidden' });
    }
    await page.waitForFunction(() => window.readyAt);
    const scripts = [];
    page.on('request', (request) => {
      if (request.resourceType() === 'script') scripts.push(request.url());
    });
    await page.evaluate(() => {
      window.editor.focus();
      window.beforeText = document.querySelector('.docx-page').textContent;
      window.afterText = 'x' + window.beforeText;
      // Take both timestamps in the page. A Playwright round trip can span a frame.
      window.addEventListener(
        'keydown',
        () => {
          window.keyAt = performance.now();
          requestAnimationFrame(function checkText() {
            const first = document.querySelector('.docx-page');
            const text = first?.querySelector('[data-paragraph-id][data-start]');
            if (
              first?.textContent === window.afterText &&
              text?.textContent.startsWith('x') &&
              text.getBoundingClientRect().height > 0
            ) {
              window.typedAt = performance.now();
            } else {
              requestAnimationFrame(checkText);
            }
          });
        },
        { capture: true, once: true }
      );
    });
    await page.keyboard.type('x');
    await page.waitForFunction(() => window.typedAt);
    await page.keyboard.press('ControlOrMeta+z');
    await page.waitForFunction(
      () => document.querySelector('.docx-page')?.textContent === window.beforeText
    );
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await page.waitForFunction(
      () => document.querySelector('.docx-page')?.textContent === window.afterText
    );
    const fontMenuMs = name === 'core' ? undefined : await openFontMenu(page);
    await page.waitForFunction(() => window.settledAt);
    await page.waitForFunction(
      () => document.querySelector('.docx-page')?.textContent === window.afterText
    );
    if (errors.length) throw errors[0];
    if (scripts.length)
      throw new Error(`First interactions requested more code: ${scripts.join(', ')}`);
    return await page.evaluate(
      (fontMenuMs) => ({
        loadedMs: window.loadedAt,
        readyMs: window.readyAt,
        typedMs: window.typedAt,
        keyToTextMs: window.typedAt - window.keyAt,
        ...(fontMenuMs !== undefined && { fontMenuMs }),
        settledMs: window.settledAt,
        firstPages: window.firstPages,
        finalPages: window.finalPages,
      }),
      fontMenuMs
    );
  } finally {
    deliver();
    server.close();
    server.closeAllConnections();
    await page.close();
  }
}

const browser = await chromium.launch();
try {
  for (const name of Object.keys(mounts)) {
    const builds = [];
    for (const parallel of [false, true]) {
      const route = await bundle(name, true, parallel);
      await measure(browser, route);
      const app = await bundle(name, false, parallel);
      builds.push({ parallel, app, route, samples: [] });
    }
    // Alternate the order so one configuration does not always get a cold CPU.
    for (let i = 0; i < runs; i++) {
      for (const { app, samples } of i % 2 ? [...builds].reverse() : builds) {
        samples.push(await measure(browser, app));
      }
    }
    for (const { parallel, app, route, samples } of builds) {
      const median = (key) => {
        const sorted = samples.map((row) => row[key]).sort((a, b) => a - b);
        return Math.round((sorted[Math.floor((runs - 1) / 2)] + sorted[Math.floor(runs / 2)]) / 2);
      };
      console.log(name, {
        fixture,
        slowdown,
        mbps,
        bundles: parallel ? 'parallel' : 'default',
        initialScripts: app.chunks,
        largestScriptBytes: app.largestScript,
        initialRouteGzipBytes: route.gzip,
        fullEditorGzipBytes: app.gzip,
        ...Object.fromEntries(Object.keys(samples[0]).map((key) => [key, median(key)])),
      });
    }
  }
} finally {
  await browser.close();
}
