// Exercise the packed fonts package outside workspace aliases. Build the package first.
//
// - `/server` and `/server/node` import in Node (ESM and CommonJS) and in Bun, and their types
//   resolve. `/server` answers a request.
// - The `docx-editor-fonts` executable runs.
// - The browser entries (`.` and `/google`) import no Node built-in and no server module, so
//   the server entries add nothing to a browser bundle.
// - Every entry of `SERVER_ENTRIES` that is Web standard imports no Node built-in.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const temporary = mkdtempSync(path.join(tmpdir(), 'fonts-consumer-'));
const consumer = path.join(temporary, 'consumer');
const packs = path.join(temporary, 'packs');

/** Entries that must run on any Web-standard runtime: no `node:` import in their graph. */
const WEB_STANDARD_ENTRIES = ['./google', './emoji', '.', './server'];
/** Entries that the browser entries must never reach. */
const SERVER_ENTRIES = ['./server', './server/node'];

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: consumer,
    encoding: 'utf8',
    timeout: 180_000,
    ...options,
  });
  if (result.error || (options.allowFailure !== true && result.status !== 0))
    throw new Error(
      `${command} ${args.join(' ')} failed: ${result.error ?? result.stderr}\n${result.stdout}`
    );
  return result;
}

/** Every file the module at `file` reaches through relative imports, and its bare imports. */
function importGraph(file) {
  const files = new Set();
  const bare = new Set();
  const visit = (current) => {
    if (files.has(current)) return;
    files.add(current);
    const source = readFileSync(current, 'utf8');
    // A whole string literal: the CommonJS asset URLs build `require('u' + 'rl')` on purpose.
    for (const match of source.matchAll(
      /(?:\bfrom\s*|\bimport\s*|\b(?:import|require)\(\s*)["']([^"']+)["'](?!\s*\+)/g
    )) {
      const specifier = match[1];
      if (specifier.startsWith('.')) visit(path.resolve(path.dirname(current), specifier));
      else bare.add(specifier);
    }
  };
  visit(file);
  return { files, bare };
}

try {
  mkdirSync(packs);
  mkdirSync(consumer);
  const [packed] = JSON.parse(
    run('npm', ['pack', path.join(root, 'packages/fonts'), '--json', '--pack-destination', packs])
      .stdout
  );
  assert.ok(
    !packed.files.some((entry) => /emoji.*[.]ttf$/i.test(entry.path)),
    'Emoji binaries must stay out of npm'
  );
  // The Release workflow writes the notice; the package must keep listing it.
  const ownManifest = JSON.parse(
    readFileSync(path.join(root, 'packages/fonts/package.json'), 'utf8')
  );
  assert.ok(ownManifest.files.includes('THIRD_PARTY_NOTICES.md'), 'files omits the notice');
  for (const file of [
    'dist/cli.js',
    'dist/server/index.d.ts',
    'dist/server/node.d.ts',
    'licenses/EMOJI-NOTICES.txt',
  ]) {
    assert.ok(
      packed.files.some((entry) => entry.path === file),
      `Packed fonts package omits ${file}`
    );
  }
  writeFileSync(
    path.join(consumer, 'package.json'),
    JSON.stringify({ private: true, type: 'module' })
  );
  run('npm', [
    'install',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    path.join(packs, packed.filename),
    '@types/node@22',
  ]);
  const installed = path.join(consumer, 'node_modules/@docx-editor.dev/fonts');
  const manifest = JSON.parse(readFileSync(path.join(installed, 'package.json'), 'utf8'));

  // Browser and Web-standard entries: no Node built-in anywhere in their graph.
  const graphOf = (entry, condition) =>
    importGraph(path.join(installed, manifest.exports[entry][condition]));
  for (const entry of WEB_STANDARD_ENTRIES) {
    for (const condition of ['import', 'require']) {
      const { bare } = graphOf(entry, condition);
      assert.deepEqual([...bare], [], `${entry} (${condition}) imports ${[...bare].join(', ')}`);
    }
  }
  // No server module is in a browser graph. The upstream download code is the marker: every
  // server entry reaches it, and a browser bundle must never carry it.
  const SERVER_MARKER = 'body is larger than';
  const browser = new Set([
    ...graphOf('.', 'import').files,
    ...graphOf('./google', 'import').files,
    ...graphOf('./emoji', 'import').files,
  ]);
  for (const file of browser) {
    assert.ok(
      !readFileSync(file, 'utf8').includes(SERVER_MARKER),
      `${path.basename(file)} in a browser graph holds server code`
    );
  }
  for (const entry of SERVER_ENTRIES) {
    const own = [...graphOf(entry, 'import').files].filter((file) => !browser.has(file));
    assert.ok(
      own.some((file) => readFileSync(file, 'utf8').includes(SERVER_MARKER)),
      `${entry} does not reach the upstream download code`
    );
  }

  // `/server/node` in Node ESM, Node CommonJS, and Bun.
  writeFileSync(
    path.join(consumer, 'node.mjs'),
    `import assert from 'node:assert/strict';
import { directoryFontStore, mirrorFonts, localEmojiFonts } from '@docx-editor.dev/fonts/server/node';
const offline = await localEmojiFonts('empty')({ families: ['Twemoji Mozilla'], defaultFamily: 'Arial' });
assert.equal(offline.failures[0].status, 404);
import { emojiFonts } from '@docx-editor.dev/fonts/emoji';
assert.equal(typeof emojiFonts(), 'function');
import { googleFontFiles, googleFonts } from '@docx-editor.dev/fonts/google';
assert.equal(typeof mirrorFonts, 'function');
const store = directoryFontStore('store');
const [file] = googleFontFiles({ families: ['Carlito'] });
assert.equal(await store.get(file.key), undefined);
const report = await mirrorFonts({ directory: 'empty', families: ['Carlito'], check: true });
assert.equal(report.ok, false);
assert.equal(report.missing.length, 4);
assert.equal(typeof googleFonts({ source: '/fonts' }), 'function');
// The handler serves a stored file, verified against its key, with no upstream.
const { createFontHandler } = await import('@docx-editor.dev/fonts/server');
const regular = googleFontFiles({ families: ['Carlito'] }).find(
  (entry) => entry.weight === 400 && entry.style === 'normal'
);
const asset = new Uint8Array(
  await (await import('node:fs/promises')).readFile(
    'node_modules/@docx-editor.dev/fonts/assets/Carlito-Regular.ttf'
  )
);
const handler = createFontHandler({
  upstream: false,
  store: { get: async (key) => (key === regular.key ? asset : undefined), put: async () => {} },
});
const served = await handler(new Request('https://app.example/fonts/' + regular.key));
assert.equal(served.status, 200);
assert.equal(served.headers.get('content-type'), 'font/ttf');
assert.equal((await served.arrayBuffer()).byteLength, regular.byteLength);
assert.equal((await handler(new Request('https://app.example/fonts/..%2fx'))).status, 404);
console.log('esm ok');
`
  );
  writeFileSync(
    path.join(consumer, 'node.cjs'),
    `const assert = require('node:assert/strict');
const { mirrorFonts, directoryFontStore } = require('@docx-editor.dev/fonts/server/node');
const { googleFontFiles } = require('@docx-editor.dev/fonts/google');
const { createFontHandler } = require('@docx-editor.dev/fonts/server');
assert.equal(typeof createFontHandler(), 'function');
assert.equal(typeof mirrorFonts, 'function');
assert.equal(typeof directoryFontStore, 'function');
assert.equal(googleFontFiles({ families: ['Carlito'] }).length, 4);
console.log('cjs ok');
`
  );
  process.stdout.write(run('node', ['node.mjs']).stdout);
  process.stdout.write(run('node', ['node.cjs']).stdout);
  process.stdout.write(run('bun', ['node.mjs']).stdout);
  process.stdout.write(run('bun', ['node.cjs']).stdout);

  // Types: the new entries resolve under Node's own resolution.
  writeFileSync(
    path.join(consumer, 'types.mts'),
    `import { localEmojiFonts, prepareEmojiFonts, mirrorFonts, type FontStore, type MirrorReport } from '@docx-editor.dev/fonts/server/node';
import { createFontHandler, type FontHandlerEvent, type FontHandlerOptions } from '@docx-editor.dev/fonts/server';
const handlerOptions: FontHandlerOptions = { upstream: false, onEvent: (event: FontHandlerEvent) => void event.code };
const handle: (request: Request) => Promise<Response> = createFontHandler(handlerOptions);
void handle;
import { googleFonts, googleFontFiles, type GoogleFontFile, type GoogleFontsSource } from '@docx-editor.dev/fonts/google';
import { emojiFonts } from '@docx-editor.dev/fonts/emoji';
emojiFonts({ source: '/emoji', families: ['Twemoji Mozilla'] });
localEmojiFonts('store');
prepareEmojiFonts('store').then(resolve => resolve({ families: [], defaultFamily: 'Arial' }));
const source: GoogleFontsSource = { baseUrl: '/fonts', url: (file: GoogleFontFile) => file.key };
googleFonts({ source, onFailure: ({ code, status }) => void [code, status] });
const store: FontStore = { get: async () => undefined, put: async () => {} };
const report: Promise<MirrorReport> = mirrorFonts({ directory: 'x' });
void [store, report, googleFontFiles()];
`
  );
  writeFileSync(
    path.join(consumer, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        target: 'ES2022',
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        lib: ['ES2022', 'DOM'],
        types: ['node'],
        skipLibCheck: false,
      },
      files: ['types.mts'],
    })
  );
  run('node', [path.join(root, 'node_modules/typescript7/bin/tsc'), '-p', 'tsconfig.json']);

  // `/server` bundles for an edge runtime: the browser target, with no Node built-in.
  writeFileSync(
    path.join(consumer, 'edge.mjs'),
    `import { createFontHandler } from '@docx-editor.dev/fonts/server';
export default { fetch: createFontHandler() };
`
  );
  run('bun', ['build', 'edge.mjs', '--target', 'browser', '--outfile', 'edge-out.js']);
  assert.ok(
    !/node:/.test(readFileSync(path.join(consumer, 'edge-out.js'), 'utf8')),
    'the edge bundle of /server names a Node built-in'
  );

  // The executable.
  const bin = path.join(consumer, 'node_modules/.bin/docx-editor-fonts');
  const help = run(bin, ['--help']);
  assert.match(help.stdout, /Usage: docx-editor-fonts mirror/);
  const check = run(bin, ['mirror', 'empty', '--families', 'Carlito', '--check'], {
    allowFailure: true,
  });
  assert.equal(check.status, 1, check.stderr);
  assert.match(check.stderr, /missing/);
  console.log('fonts consumer check passed');
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
