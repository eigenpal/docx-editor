#!/usr/bin/env node
//
// Installs the packages the way a consumer does — from tarballs, into an empty project,
// with npm resolving what it finds inside them — and builds a real app against the result.
//
// This is the only check that reads a published manifest rather than a workspace one, so
// it is the only place a `workspace:` range, a missing `exports` subpath or a `files` list
// that drops a needed file can fail before a user hits it.
import {
  cpSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { availablePort, stopServer } from './consumer-server.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const tempRoot = mkdtempSync(path.join(tmpdir(), 'docx-editor-consumers-'));
const packDir = path.join(tempRoot, 'packs');
const reactAppDir = path.join(tempRoot, 'react-app');
const vueAppDir = path.join(tempRoot, 'vue-app');
const nextAppDir = path.join(tempRoot, 'next-app');
const stagedPackagesDir = path.join(tempRoot, 'staged-packages');

const bumpRank = { patch: 1, minor: 2, major: 3 };
const MINIMAL_DOCX_BASE64 =
  'UEsDBBQAAAAIAK66Hl10JJxTuwAAAD4BAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbJWQuQ7CMAyGX6XKiqgRAwNquwArMPACVuq2EbkUm+vtSTk6sDHa//FZrk6PSFzcnfVcq0EkrgFYD+SQyxDJZ6ULyaHkMfUQUZ+xJ1guFivQwQt5mcvYoZpqSx1erBS7e16zCb5WiSyrYvM2jqxaYYzWaJSsw9W3P5T5h1Dm5MvDg4k8ywYFTXW4UkqmpeKISfboch3cQmqhDfriMqIcjX/xQtcZTVN+bIspaGI2vne2nBSHxn/vgNfbmidQSwMEFAAAAAgArroeXWF7L0OIAAAA8gAAAAsAAABfcmVscy8ucmVsc43POQ7CMBAF0KtEPkAmUFCg2BVNWsQFLHu8iHjReBBwe1xQEERBOYve15/PuGqOJbcQaxseac1NisBcjwDNBEy6jaVi7hdXKGnuI3mo2ly1R9hP0wHo0xBqYw6LlYIWuxPD5VnxH7s4Fw2eirklzPwj4uujy5o8shT3Qhbsez12VoCaYVNRvQBQSwMEFAAAAAgArroeXeGNti99AAAApgAAABEAAAB3b3JkL2RvY3VtZW50LnhtbDWOQQ7CMAwEv1L1AaTiwKEqufOMkIQ2UmxHtiHwexwhLmNbu17t1tdE8QkZdXpDRVn7dT5U2+qcxCNDkBO1jKY9iCGonby7TpwaU8wiBXeo7rwsFweh4Owt8k7pM2Yb4AH1NxQNteY0RcJXZimEmxvKoJmM5jf+vm35N/NfUEsBAhQAFAAAAAgArroeXXQknFO7AAAAPgEAABMAAAAAAAAAAAAAAAAAAAAAAFtDb250ZW50X1R5cGVzXS54bWxQSwECFAAUAAAACACuuh5dYXsvQ4gAAADyAAAACwAAAAAAAAAAAAAAAADsAAAAX3JlbHMvLnJlbHNQSwECFAAUAAAACACuuh5d4Y22L30AAACmAAAAEQAAAAAAAAAAAAAAAACdAQAAd29yZC9kb2N1bWVudC54bWxQSwUGAAAAAAMAAwC5AAAASQIAAAAA';

// This check runs before `changeset version`. Stage the versions that the fixed group will
// publish, so a peer floor for that pending release is tested against matching local tarballs.
function nextVersion(version, bump) {
  const [major, minor, patch] = version.split('.').map(Number);
  if (bump === 'major') return `${major + 1}.0.0`;
  if (bump === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

function pendingPackageVersions() {
  const changesetDir = path.join(ROOT, '.changeset');
  const bumps = new Map();
  for (const file of readdirSync(changesetDir).filter((name) => name.endsWith('.md'))) {
    const frontmatter = /^---\n([\s\S]*?)\n---/.exec(
      readFileSync(path.join(changesetDir, file), 'utf8')
    )?.[1];
    if (!frontmatter) continue;
    for (const match of frontmatter.matchAll(
      /^['"]?(@docx-editor\.dev\/[^'":]+)['"]?: (patch|minor|major)$/gm
    )) {
      const [, name, bump] = match;
      const current = bumps.get(name);
      if (!current || bumpRank[bump] > bumpRank[current]) bumps.set(name, bump);
    }
  }
  const config = JSON.parse(readFileSync(path.join(changesetDir, 'config.json'), 'utf8'));
  for (const group of config.fixed ?? []) {
    const groupBump = group
      .map((name) => bumps.get(name))
      .filter(Boolean)
      .sort((a, b) => bumpRank[b] - bumpRank[a])[0];
    if (groupBump) for (const name of group) bumps.set(name, groupBump);
  }
  const versions = new Map();
  for (const [name, bump] of bumps) {
    const packageDir = readdirSync(path.join(ROOT, 'packages'))
      .map((entry) => path.join(ROOT, 'packages', entry))
      .find((dir) => {
        try {
          return JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).name === name;
        } catch {
          return false;
        }
      });
    if (!packageDir) continue;
    const manifest = JSON.parse(readFileSync(path.join(packageDir, 'package.json'), 'utf8'));
    versions.set(name, nextVersion(manifest.version, bump));
  }
  return versions;
}

const pendingVersions = pendingPackageVersions();

function run(command, args, options = {}) {
  const spawn = (spawnArgs) =>
    spawnSync(command, spawnArgs, {
      cwd: options.cwd ?? ROOT,
      encoding: 'utf8',
      stdio: options.capture ? 'pipe' : 'inherit',
      env: { ...process.env, ...options.env },
    });
  let result = spawn(args);
  // CI installs with `prefer-offline` from a restored cache. A cached packument older than a
  // dependency's newest release fails with ETARGET, so one retry asks the registry.
  if (result.status !== 0 && command === 'npm' && args[0] === 'install') {
    console.warn('npm install failed; retrying once with --prefer-online.');
    result = spawn([...args, '--prefer-online']);
  }
  if (result.status !== 0) {
    if (options.capture) {
      process.stderr.write(result.stdout ?? '');
      process.stderr.write(result.stderr ?? '');
    }
    throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status}`);
  }
  return result.stdout ?? '';
}

// A `~x.y.z` range's satisfaction for a staged internal version, without a semver dep.
// Only the tilde form appears in this repo's internal peer floors; anything else is
// treated as unsatisfied so the staging below rewrites it the way `changeset version`
// would rather than shipping a tarball npm refuses.
function tildeRangeSatisfies(range, version) {
  const match = /^~(\d+)\.(\d+)\.(\d+)$/.exec(range);
  if (!match) return false;
  const [major, minor, patch] = version.split('.').map(Number);
  return Number(match[1]) === major && Number(match[2]) === minor && patch >= Number(match[3]);
}

function packPackage(packagePath) {
  const source = path.join(ROOT, packagePath);
  const manifest = JSON.parse(readFileSync(path.join(source, 'package.json'), 'utf8'));
  const pendingVersion = pendingVersions.get(manifest.name);
  // Mirror what `changeset version` will publish: the bumped version AND every internal peer or
  // runtime dependency floor left behind by a fixed-group bump. Otherwise npm may satisfy a
  // staged package from the registry and the consumer smoke test never exercises its tarball.
  const stageInternalRanges = (ranges = {}) => {
    const staged = {};
    let changed = false;
    for (const [dependencyName, range] of Object.entries(ranges)) {
      const dependencyPending = pendingVersions.get(dependencyName);
      if (dependencyPending && !tildeRangeSatisfies(range, dependencyPending)) {
        staged[dependencyName] = `~${dependencyPending}`;
        changed = true;
      } else {
        staged[dependencyName] = range;
      }
    }
    return { staged, changed };
  };
  const peers = stageInternalRanges(manifest.peerDependencies);
  const dependencies = stageInternalRanges(manifest.dependencies);
  let packSource = source;
  if (
    (pendingVersion && pendingVersion !== manifest.version) ||
    peers.changed ||
    dependencies.changed
  ) {
    mkdirSync(stagedPackagesDir, { recursive: true });
    packSource = path.join(stagedPackagesDir, path.basename(packagePath));
    cpSync(source, packSource, { recursive: true });
    const staged = {
      ...manifest,
      ...(pendingVersion ? { version: pendingVersion } : {}),
      ...(manifest.peerDependencies ? { peerDependencies: peers.staged } : {}),
      ...(manifest.dependencies ? { dependencies: dependencies.staged } : {}),
    };
    writeFileSync(path.join(packSource, 'package.json'), `${JSON.stringify(staged, null, 2)}\n`);
  }
  const output = run('npm', ['pack', packSource, '--json', '--pack-destination', packDir], {
    capture: true,
  });
  const [packed] = JSON.parse(output);
  if (!packed?.filename) throw new Error(`npm pack returned no filename for ${packagePath}`);
  return path.join(packDir, packed.filename);
}

function assertNoConverters(appDir) {
  const lock = JSON.parse(readFileSync(path.join(appDir, 'package-lock.json'), 'utf8'));
  const installed = Object.keys(lock.packages ?? {}).filter((name) =>
    /node_modules\/@docx-editor\.dev\/docx-to-(markdown|pdf)$/.test(name)
  );
  if (installed.length)
    throw new Error(`Editor installation includes converters: ${installed.join(', ')}`);
  console.log('Editor installation contains no Markdown or PDF converter.');
}

// Serves the built Next.js app and asks for the page that renders the editor. The server
// must answer 200 with the page's own markup; a crash in server rendering answers 500.
async function assertNextPageRenders(appDir, env) {
  const port = await availablePort();
  const nextBin = path.join(appDir, 'node_modules/next/dist/bin/next');
  const server = spawn(
    process.execPath,
    [nextBin, 'start', '--hostname', '127.0.0.1', '--port', String(port)],
    {
      cwd: appDir,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  let log = '';
  server.stdout.on('data', (chunk) => (log += chunk));
  server.stderr.on('data', (chunk) => (log += chunk));
  try {
    const deadline = Date.now() + 60_000;
    let lastError;
    while (Date.now() < deadline) {
      if (server.exitCode !== null) break;
      try {
        const response = await fetch(`http://127.0.0.1:${port}/`);
        const html = await response.text();
        if (response.status !== 200) {
          throw new Error(`Next.js consumer page answered ${response.status}`);
        }
        if (!html.includes('data-consumer="next"') || !html.includes('docx-toolbar__')) {
          throw new Error('Next.js consumer page is missing its server-rendered markup');
        }
        const direct = await fetch(`http://127.0.0.1:${port}/direct`);
        const shell = await direct.text();
        if (
          !direct.ok ||
          !shell.includes('data-control="contentControl.inspector"') ||
          !/data-ruler="\d+"/.test(shell) ||
          !/data-version="[^"]+"/.test(shell) ||
          !shell.includes('docx-toolbar__') ||
          !shell.includes('docx-editor__loading')
        ) {
          throw new Error(
            'Next.js consumer page did not render the editor from a server component'
          );
        }
        return;
      } catch (error) {
        lastError = error;
        if (error instanceof Error && error.message.startsWith('Next.js consumer page')) break;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    process.stderr.write(log);
    throw lastError ?? new Error('next start exited before it served the page');
  } finally {
    await stopServer(server);
  }
}

try {
  if (process.env.SKIP_CONSUMER_INSTALL_BUILD !== '1') {
    run('bun', ['run', 'build']);
    run('bun', ['run', '--filter', '@docx-editor.dev/telemetry', 'build']);
  }

  mkdirSync(packDir, { recursive: true });

  // Install the editors without converters. Conversion packages require a separate opt-in.
  const tarballs = [
    packPackage('packages/i18n'),
    packPackage('packages/core'),
    packPackage('packages/react'),
    packPackage('packages/vue'),
    packPackage('packages/fonts'),
    packPackage('packages/editor-api'),
    packPackage('packages/pro'),
    packPackage('packages/telemetry'),
  ];

  mkdirSync(path.join(reactAppDir, 'src'), { recursive: true });
  writeFileSync(
    path.join(reactAppDir, 'package.json'),
    JSON.stringify(
      {
        private: true,
        type: 'module',
        scripts: {
          typecheck: 'tsc --noEmit',
          build: 'npm run typecheck && vite build',
        },
        dependencies: {},
        devDependencies: {},
      },
      null,
      2
    )
  );
  writeFileSync(
    path.join(reactAppDir, 'index.html'),
    '<div id="root"></div><script type="module" src="/src/main.tsx"></script>\n'
  );
  // The imports are the contract: the packaged editor, the engine the adapter holds as a
  // peer, the stylesheet (which ships from the engine, not the adapter), the fonts, and
  // the licensed packages. A subpath that stops being exported fails here.
  writeFileSync(
    path.join(reactAppDir, 'src/main.tsx'),
    `import { createRoot } from 'react-dom/client';
import { DocxEditor } from '@docx-editor.dev/react';
import * as Engine from '@docx-editor.dev/core';
import * as EngineEditor from '@docx-editor.dev/core/editor';
import * as Fonts from '@docx-editor.dev/fonts';
import * as EditorApi from '@docx-editor.dev/editor-api';
import * as Collaboration from '@docx-editor.dev/pro/collaboration';
import * as CollaborationWebrtc from '@docx-editor.dev/pro/collaboration/webrtc';
import * as CollaborationHocuspocus from '@docx-editor.dev/pro/collaboration/hocuspocus';
import * as Pro from '@docx-editor.dev/pro';
import * as ProReact from '@docx-editor.dev/pro/react';
import { hyphenationModule } from '@docx-editor.dev/pro/hyphenation';
import { createTelemetry, memoryExporter } from '@docx-editor.dev/telemetry';
import * as TelemetryOtel from '@docx-editor.dev/telemetry/otel';
import * as TelemetrySentry from '@docx-editor.dev/telemetry/sentry';
import '@docx-editor.dev/core/styles/editor.css';

const telemetry = createTelemetry({ exporters: [memoryExporter()] });
// The host supplies every hyphenation language; this one only proves the option type-checks.
const patterns = { de: () => ({ leftMin: 2, rightMin: 2, patterns: '1b', exceptions: '' }) };
console.assert(typeof TelemetryOtel.otelExporter === 'function');
console.assert(typeof TelemetrySentry.sentryExporter === 'function');

const exportedSurfaceChecks = [
  Engine,
  EngineEditor,
  Fonts,
  EditorApi,
  Collaboration,
  CollaborationWebrtc,
  CollaborationHocuspocus,
  Pro,
  ProReact,
];
console.assert(exportedSurfaceChecks.every((entry) => typeof entry === 'object' && entry !== null));
void exportedSurfaceChecks;

createRoot(document.getElementById('root')!).render(
  <DocxEditor modules={[telemetry.module, hyphenationModule({ patterns, preload: ['de-DE'] })]} />
);
`
  );
  writeFileSync(
    path.join(reactAppDir, 'src/vite-env.d.ts'),
    '/// <reference types="vite/client" />\n'
  );
  writeFileSync(
    path.join(reactAppDir, 'vite.config.ts'),
    `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({ plugins: [react()] });
`
  );
  writeFileSync(
    path.join(reactAppDir, 'tsconfig.json'),
    JSON.stringify(
      {
        compilerOptions: {
          strict: true,
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          jsx: 'react-jsx',
          skipLibCheck: true,
        },
        include: ['src/**/*.ts', 'src/**/*.tsx'],
      },
      null,
      2
    )
  );
  run(
    'npm',
    [
      'install',
      '--ignore-scripts',
      'react',
      'react-dom',
      'yjs',
      'y-protocols',
      'y-webrtc',
      '@hocuspocus/provider',
      '@opentelemetry/api',
      '@types/react',
      '@types/react-dom',
      '@vitejs/plugin-react',
      'vite',
      'typescript',
      ...tarballs,
    ],
    { cwd: reactAppDir }
  );
  assertNoConverters(reactAppDir);
  run('npm', ['run', 'build'], { cwd: reactAppDir });
  // Server integrations must resolve from the same tarball without entering the browser bundle.
  run('npm', ['install', '--ignore-scripts', '@hocuspocus/server', '@types/node'], {
    cwd: reactAppDir,
  });
  writeFileSync(
    path.join(reactAppDir, 'src/telemetry-server.ts'),
    `import { withCollaborationTelemetry, serveMetrics } from '@docx-editor.dev/telemetry/hocuspocus';
import { telemetryRoute, validateTelemetryEvents } from '@docx-editor.dev/telemetry/ingest';
import { prometheusRegistry, metricsHandler } from '@docx-editor.dev/telemetry/prometheus';
import { roomTelemetry } from '@docx-editor.dev/telemetry/server';

const metrics = prometheusRegistry();
export const rooms = roomTelemetry({ exporters: [metrics] });
export const wrapped = withCollaborationTelemetry({}, { exporters: [metrics] });
export const handlers = [metricsHandler(metrics), serveMetrics(metrics)];
export const POST = telemetryRoute({ forward: async (events) => { validateTelemetryEvents(events); } });
`
  );
  run('npm', ['run', 'typecheck'], { cwd: reactAppDir });
  run(
    'node',
    [
      '--input-type=module',
      '--eval',
      `const entries = {
        '': 'createTelemetry', otel: 'otelExporter', sentry: 'sentryExporter',
        prometheus: 'prometheusRegistry', server: 'roomTelemetry',
        hocuspocus: 'withCollaborationTelemetry', ingest: 'telemetryRoute',
      };
      for (const [entry, name] of Object.entries(entries)) {
        const pkg = await import('@docx-editor.dev/telemetry' + (entry ? '/' + entry : ''));
        if (typeof pkg[name] !== 'function') throw new Error('Missing telemetry export: ' + name);
      }
      const { createTelemetry, memoryExporter } = await import('@docx-editor.dev/telemetry');
      const telemetry = createTelemetry({ exporters: [memoryExporter()] });
      await telemetry.shutdown();`,
    ],
    { cwd: reactAppDir }
  );
  console.log('Packed telemetry browser, server, and declaration checks passed.');
  // Install Markdown only after the editor builds without either converter.
  run('npm', ['install', '--ignore-scripts', packPackage('packages/docx-to-markdown')], {
    cwd: reactAppDir,
  });
  // Exercise both installed runtime entries and their conversion assets.
  run(
    'node',
    [
      '--input-type=module',
      '--eval',
      `const pkg = await import('@docx-editor.dev/docx-to-markdown'); const result = await pkg.exportMarkdown(Uint8Array.from(Buffer.from('${MINIMAL_DOCX_BASE64}', 'base64'))); if (result.markdown !== 'Installed conversion') throw new Error(result.markdown);`,
    ],
    { cwd: reactAppDir }
  );
  run(
    'node',
    [
      '--input-type=commonjs',
      '--eval',
      `const pkg = require('@docx-editor.dev/docx-to-markdown'); void (async () => { const result = await pkg.exportMarkdown(Uint8Array.from(Buffer.from('${MINIMAL_DOCX_BASE64}', 'base64'))); if (result.markdown !== 'Installed conversion') throw new Error(result.markdown); })().catch((error) => { console.error(error); process.exitCode = 1; });`,
    ],
    { cwd: reactAppDir }
  );

  run('node', [path.join(ROOT, 'scripts/check-markdown-consumer.mjs'), reactAppDir]);

  // The consumer has NO Tailwind and no PostCSS — exactly the host the shipped
  // stylesheet must carry on its own. Assert the CSS vite emitted is the compiled,
  // `.docx-editor`-scoped artifact: a raw `@tailwind` directive here means the chrome
  // ships unstyled to Tailwind-less hosts and doubly-styled to Tailwind hosts.
  const assetsDir = path.join(reactAppDir, 'dist', 'assets');
  const emittedCss = readdirSync(assetsDir)
    .filter((name) => name.endsWith('.css'))
    .map((name) => readFileSync(path.join(assetsDir, name), 'utf8'))
    .join('\n');
  if (emittedCss.length === 0) {
    throw new Error('consumer build emitted no CSS asset');
  }
  // The emitted CSS is MINIFIED: quotes drop from attribute selectors and the file is
  // one line, so every check below is written against the minified shape.
  const minified = emittedCss.replace(/\/\*[\s\S]*?\*\//g, '');
  if (/@tailwind\b/.test(minified)) {
    throw new Error('consumer CSS still contains a raw @tailwind directive');
  }
  if (!/\.docx-editor \.flex\b/.test(minified)) {
    throw new Error('consumer CSS is missing .docx-editor-scoped utilities');
  }
  if (!/\.docx-editor \[contenteditable=["']?true["']?\]/.test(minified)) {
    throw new Error('consumer CSS is missing the scoped [contenteditable] caret rule');
  }
  // A selector STARTING with [contenteditable (after {, }, comma, or file start)
  // would reach every rich-text field in a host app.
  if (/(^|[{},])\s*\[contenteditable/.test(minified)) {
    throw new Error('consumer CSS contains an unscoped [contenteditable] rule');
  }
  console.log('Fresh React consumer install/build passed (CSS compiled and scoped).');

  // The supported React 18 line drops inert={true} from the HTML. Check the
  // actual server output before hydration, where client effects cannot help.
  const react18Dir = mkdtempSync(path.join(tempRoot, 'react-18-'));
  const reactPacks = tarballs.filter((file) =>
    /^docx-editor\.dev-(core|i18n|react)-\d/.test(path.basename(file))
  );
  if (reactPacks.length !== 3) throw new Error('Missing React peer test packages');
  writeFileSync(path.join(react18Dir, 'package.json'), '{"private":true,"type":"module"}');
  run(
    'npm',
    [
      'install',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      'react@18.0.0',
      'react-dom@18.0.0',
      ...reactPacks,
    ],
    { cwd: react18Dir }
  );
  run(
    'node',
    [
      '--input-type=module',
      '--eval',
      `import { createElement } from 'react';
      import { renderToString } from 'react-dom/server';
      import { DocxEditor } from '@docx-editor.dev/react';
      const html = renderToString(createElement(DocxEditor, { document: 'blank', fonts: [] }));
      const pane = html.match(/<aside\\b[^>]*>/g)?.find(tag => tag.includes('docx-nav__panel-shell'));
      if (!pane || !/\\sinert[ =>]/.test(pane)) {
        throw new Error('The closed navigation pane must be inert before hydration.');
      }`,
    ],
    { cwd: react18Dir, env: { NODE_ENV: 'production' } }
  );
  console.log('React 18 server rendering passed.');

  mkdirSync(path.join(vueAppDir, 'src'), { recursive: true });
  writeFileSync(
    path.join(vueAppDir, 'package.json'),
    JSON.stringify(
      {
        private: true,
        type: 'module',
        scripts: {
          typecheck: 'tsc --noEmit',
          build: 'npm run typecheck && vite build',
        },
        dependencies: {},
        devDependencies: {},
      },
      null,
      2
    )
  );
  writeFileSync(
    path.join(vueAppDir, 'index.html'),
    '<div id="app"></div><script type="module" src="/src/main.ts"></script>\n'
  );
  writeFileSync(
    path.join(vueAppDir, 'src/main.ts'),
    `import { createApp, h } from 'vue';
import { DocxEditor } from '@docx-editor.dev/vue';
import * as Engine from '@docx-editor.dev/core';
import * as EngineEditor from '@docx-editor.dev/core/editor';
import * as Fonts from '@docx-editor.dev/fonts';
import * as EditorApi from '@docx-editor.dev/editor-api';
import * as Pro from '@docx-editor.dev/pro';
import * as ProVue from '@docx-editor.dev/pro/vue';
import { createTelemetry, memoryExporter } from '@docx-editor.dev/telemetry';
import * as TelemetryOtel from '@docx-editor.dev/telemetry/otel';
import * as TelemetrySentry from '@docx-editor.dev/telemetry/sentry';
import '@docx-editor.dev/core/styles/editor.css';

const telemetry = createTelemetry({ exporters: [memoryExporter()] });
console.assert(typeof TelemetryOtel.otelExporter === 'function');
console.assert(typeof TelemetrySentry.sentryExporter === 'function');

const exportedSurfaceChecks = [Engine, EngineEditor, Fonts, EditorApi, Pro, ProVue];
console.assert(exportedSurfaceChecks.every((entry) => typeof entry === 'object' && entry !== null));
void exportedSurfaceChecks;

createApp({ render: () => h(DocxEditor, { modules: [telemetry.module] }) }).mount('#app');
`
  );
  writeFileSync(
    path.join(vueAppDir, 'src/vite-env.d.ts'),
    '/// <reference types="vite/client" />\n'
  );
  writeFileSync(
    path.join(vueAppDir, 'tsconfig.json'),
    JSON.stringify(
      {
        compilerOptions: {
          strict: true,
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          skipLibCheck: true,
        },
        include: ['src/**/*.ts'],
      },
      null,
      2
    )
  );
  run(
    'npm',
    [
      'install',
      '--ignore-scripts',
      'vue',
      'yjs',
      'y-protocols',
      'y-webrtc',
      '@hocuspocus/provider',
      '@opentelemetry/api',
      'vite',
      'typescript',
      ...tarballs,
    ],
    { cwd: vueAppDir }
  );
  assertNoConverters(vueAppDir);
  run('npm', ['run', 'build'], { cwd: vueAppDir });
  console.log('Fresh Vue consumer install/build passed.');

  // The Vite app skips library checks. Verify the Vue declarations and named
  // imports at the peer floor too, without React or collaboration providers.
  const vuePacks = tarballs.filter((file) =>
    /^docx-editor\.dev-(core|i18n|pro|vue)-\d/.test(path.basename(file))
  );
  if (vuePacks.length !== 4) throw new Error('Missing Vue peer test packages');
  for (const version of ['3.3.0', '3.4.0', '^3.5.0']) {
    const cwd = mkdtempSync(path.join(tempRoot, 'vue-peer-'));
    writeFileSync(path.join(cwd, 'package.json'), '{"private":true,"type":"module"}');
    run(
      'npm',
      ['install', '--ignore-scripts', '--no-audit', '--no-fund', `vue@${version}`, ...vuePacks],
      { cwd }
    );
    const { packages } = JSON.parse(readFileSync(path.join(cwd, 'package-lock.json'), 'utf8'));
    for (const name of ['vue', '@docx-editor.dev/core', '@docx-editor.dev/vue']) {
      const copies = Object.keys(packages).filter((key) => key.endsWith(`node_modules/${name}`));
      if (copies.length !== 1)
        throw new Error(`Expected one copy of ${name}, got ${copies.length}`);
    }
    const probe = `import { DocxEditor, DocxEditorChartPane } from '@docx-editor.dev/vue';
import { DocxEditorCollaborationRoot } from '@docx-editor.dev/pro/vue';
if (!DocxEditor || !DocxEditorChartPane || !DocxEditorCollaborationRoot) throw Error('Missing Vue export');
`;
    run(process.execPath, ['--input-type=module', '-e', probe], { cwd });
    writeFileSync(
      path.join(cwd, 'probe.ts'),
      probe +
        `
type ChartProps = InstanceType<typeof DocxEditorChartPane>['$props'];
const props: ChartProps = { className: 'chart' };
// @ts-expect-error The emitted declarations must still enforce the prop type.
const bad: ChartProps = { className: 42 };
`
    );
    run(
      process.execPath,
      [
        path.join(ROOT, 'node_modules/typescript7/bin/tsc'),
        '--noEmit',
        '--strict',
        '--skipLibCheck',
        'false',
        '--target',
        'ES2022',
        '--module',
        'ESNext',
        '--moduleResolution',
        'Bundler',
        'probe.ts',
      ],
      { cwd }
    );
    console.log(
      `Vue ${packages['node_modules/vue'].version} runtime and declaration checks passed.`
    );
  }

  // Next.js renders a client component on the server too, so it resolves every package with
  // the `node` condition, where Vite above takes `browser`. That is how 2.42.0 broke: the
  // Node build of emf-converter 5.0.0 imported the optional `@napi-rs/canvas` addon with no
  // bundler directive, and Turbopack refused to build any Next.js app that rendered the
  // editor. Build with both bundlers Next.js ships, without the optional addon installed,
  // then serve the page, because a bundle can build and still fail when the server renders it.
  mkdirSync(path.join(nextAppDir, 'app/direct'), { recursive: true });
  writeFileSync(
    path.join(nextAppDir, 'package.json'),
    JSON.stringify(
      {
        private: true,
        scripts: {
          build: 'next build',
          'build:webpack': 'next build --webpack',
          start: 'next start',
        },
        dependencies: {},
        devDependencies: {},
      },
      null,
      2
    )
  );
  writeFileSync(
    path.join(nextAppDir, 'app/layout.tsx'),
    `import type { ReactNode } from 'react';
import '@docx-editor.dev/core/styles/editor.css';

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
`
  );
  writeFileSync(
    path.join(nextAppDir, 'app/editor.tsx'),
    `'use client';
import { DocxEditor } from '@docx-editor.dev/react';
import * as Engine from '@docx-editor.dev/core';
import * as EngineEditor from '@docx-editor.dev/core/editor';
import * as Pro from '@docx-editor.dev/pro';
import * as ProReact from '@docx-editor.dev/pro/react';
import { hyphenationModule } from '@docx-editor.dev/pro/hyphenation';

const exportedSurfaceChecks = [Engine, EngineEditor, Pro, ProReact];
console.assert(exportedSurfaceChecks.every((entry) => typeof entry === 'object' && entry !== null));
const modules = [
  hyphenationModule({
    patterns: { de: () => ({ leftMin: 2, rightMin: 2, patterns: '1b', exceptions: '' }) },
  }),
];

export default function Editor() {
  return <DocxEditor modules={modules} />;
}
`
  );
  writeFileSync(
    path.join(nextAppDir, 'app/page.tsx'),
    `import Editor from './editor';

export default function Page() {
  return (
    <main data-consumer="next">
      <Editor />
    </main>
  );
}
`
  );
  writeFileSync(
    path.join(nextAppDir, 'tsconfig.json'),
    JSON.stringify(
      {
        compilerOptions: {
          strict: true,
          target: 'ES2022',
          lib: ['dom', 'dom.iterable', 'esnext'],
          module: 'ESNext',
          moduleResolution: 'Bundler',
          jsx: 'react-jsx',
          noEmit: true,
          isolatedModules: true,
          esModuleInterop: true,
          resolveJsonModule: true,
          skipLibCheck: true,
          plugins: [{ name: 'next' }],
        },
        include: ['next-env.d.ts', '**/*.ts', '**/*.tsx', '.next/types/**/*.ts'],
        exclude: ['node_modules'],
      },
      null,
      2
    )
  );
  run(
    'npm',
    [
      'install',
      '--ignore-scripts',
      'next',
      'react',
      'react-dom',
      'yjs',
      'y-protocols',
      '@types/react',
      '@types/react-dom',
      '@types/node',
      'typescript',
      ...tarballs,
    ],
    { cwd: nextAppDir }
  );
  assertNoConverters(nextAppDir);
  // Import the packed adapter's data constants by name on the server. A shared
  // chunk with a client context fails during page collection in Turbopack.
  // OBJECT_SLOT_PARTS maps slots to React components, not data.
  const constants = JSON.parse(
    run(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import * as editor from '@docx-editor.dev/react';
         console.log(JSON.stringify(Object.keys(editor).filter(
           key => /^[A-Z][A-Z_0-9]*$/.test(key) && key !== 'OBJECT_SLOT_PARTS'
         )));`,
      ],
      { cwd: nextAppDir, capture: true }
    )
  ).join(', ');
  writeFileSync(
    path.join(nextAppDir, 'app/direct/page.tsx'),
    `import { DocxEditor, ${constants} } from '@docx-editor.dev/react';

export default function Page() {
  const values = { ${constants} };
  if (Object.values(values).some(value => value === undefined)) throw new Error('Missing editor constant');
  return (
    <main data-control={CONTENT_CONTROL_SLOTS.inspector} data-ruler={RULER_WIDTH} data-version={VERSION}>
      <DocxEditor document="blank" fonts={[]} />
    </main>
  );
}
`
  );

  const nextEnv = { NEXT_TELEMETRY_DISABLED: '1' };
  run('npm', ['run', 'build:webpack'], { cwd: nextAppDir, env: nextEnv });
  // Turbopack is the default bundler; build it last so `next start` serves its output.
  run('npm', ['run', 'build'], { cwd: nextAppDir, env: nextEnv });
  await assertNextPageRenders(nextAppDir, nextEnv);
  console.log('Fresh Next.js consumer build (Turbopack and webpack) and server render passed.');
} finally {
  if (process.env.KEEP_CONSUMER_INSTALL_TEMP !== '1') {
    rmSync(tempRoot, { recursive: true, force: true });
  } else {
    console.log(`Kept temp apps at ${reactAppDir}, ${vueAppDir}, and ${nextAppDir}`);
  }
}
