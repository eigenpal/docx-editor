#!/usr/bin/env node
// Run after installing the packed packages in a consumer project. Exercise real server
// bundles outside that project's node_modules tree, including fonts and pagination.
import assert from 'node:assert/strict';
import {
  readFileSync,
  realpathSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { availablePort, stopServer } from './consumer-server.mjs';

const consumer = realpathSync(path.resolve(process.argv[2]));
const root = path.resolve(import.meta.dirname, '..');
const fixture = path.join(root, 'packages/docx-to-markdown/test/fixtures/narrow-pages.docx');
function run(command, args, cwd = consumer) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
  });
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status}`);
}
// The LangChain example from the integration docs runs only on request (`CHECK_LANGCHAIN=1`):
// LangChain is not a dependency of any package here, and its releases must not decide
// whether a change to this repository passes.
const langchain = process.env.CHECK_LANGCHAIN === '1';
run('npm', [
  'install',
  '--ignore-scripts',
  'next@16.3.4',
  // `langsmith` comes with `@langchain/core`; its 0.10.10 declarations do not type-check.
  ...(langchain
    ? ['@langchain/core@1.2.9', '@langchain/textsplitters@1.0.1', 'langsmith@0.10.9']
    : []),
  '@types/node@22',
]);
// The integration docs' LangChain example: page output as LangChain documents, split for
// retrieval with each chunk's page kept for citations.
const LANGCHAIN_EXAMPLE = `
const documents = result.pages.map(page => new Document({
  pageContent: page.markdown, metadata: { source: 'narrow-pages.docx', page: page.number },
}));
if (documents.length !== 15 || documents[14]?.metadata.page !== 15) throw new Error('Page metadata lost');
const chunks = await new RecursiveCharacterTextSplitter({chunkSize: 80, chunkOverlap: 10}).splitDocuments(documents);
if (chunks.length <= documents.length) throw new Error('Splitter did not create chunks');
if (new Set(chunks.map(chunk => chunk.metadata.page)).size !== 15) throw new Error('Splitter lost pages');
if (chunks.some(chunk => chunk.metadata.source !== 'narrow-pages.docx' || !chunk.metadata.page)) throw new Error('Splitter lost citation metadata');
`;
cpSync(fixture, path.join(consumer, 'narrow-pages.docx'));
writeFileSync(
  path.join(consumer, 'markdown-node.mts'),
  `
import { readFile } from 'node:fs/promises';
${langchain ? "import { Document } from '@langchain/core/documents';" : ''}
${langchain ? "import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';" : ''}
import { exportMarkdown } from '@docx-editor.dev/docx-to-markdown';
const docxBytes = await readFile('narrow-pages.docx');
const result = await exportMarkdown(docxBytes);
console.log(result.markdown);
if (result.pages.length !== 15) throw new Error('Pages lost');
if (result.pages.some((page, index) => page.number !== index + 1 || !page.markdown)) {
  throw new Error('Page numbers or text lost');
}
if (result.warnings.length) throw new Error(JSON.stringify(result.warnings));
${langchain ? LANGCHAIN_EXAMPLE : ''}
`
);
writeFileSync(
  path.join(consumer, 'tsconfig.markdown-esm.json'),
  JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      lib: ['ES2022'],
      module: 'NodeNext',
      types: ['node'],
      strict: true,
      skipLibCheck: false,
      outDir: 'markdown-check',
    },
    files: ['markdown-node.mts'],
  })
);
run('node', ['node_modules/typescript/bin/tsc', '--project', 'tsconfig.markdown-esm.json']);
run('node', ['markdown-check/markdown-node.mjs']);

writeFileSync(
  path.join(consumer, 'markdown-node.cts'),
  `
import { readFile } from 'node:fs/promises';
import * as api from '@docx-editor.dev/docx-to-markdown';
import { DocumentOpenError, ExportResourceError, type MarkdownExportResult } from '@docx-editor.dev/docx-to-markdown';
// Class exports must remain usable as both values and types in CommonJS.
const openError: DocumentOpenError = new DocumentOpenError('aborted');
const resourceError: ExportResourceError = new ExportResourceError('aborted', 'Cancelled');
void [openError, resourceError];
async function main() {
  const result: MarkdownExportResult = await api.exportMarkdown(await readFile('narrow-pages.docx'));
  if (result.pages.length !== 15 || result.warnings.length) throw new Error('CommonJS conversion failed');
  const esm = await import('@docx-editor.dev/docx-to-markdown');
  // Check the bridge declares every runtime value, not just the basic converter.
  const values: Record<keyof typeof esm, unknown> = api;
  void values;
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
`
);
writeFileSync(
  path.join(consumer, 'tsconfig.markdown-cjs.json'),
  JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      lib: ['ES2022'],
      module: 'Node16',
      types: ['node'],
      strict: true,
      skipLibCheck: false,
      outDir: 'markdown-check',
    },
    files: ['markdown-node.cts'],
  })
);
run('node', ['node_modules/typescript/bin/tsc', '--project', 'tsconfig.markdown-cjs.json']);
run('node', ['markdown-check/markdown-node.cjs']);

const nextApp = path.join(consumer, 'markdown-next');
mkdirSync(path.join(nextApp, 'app/api/convert'), { recursive: true });
writeFileSync(
  path.join(nextApp, 'package.json'),
  JSON.stringify({ private: true, type: 'module' })
);
writeFileSync(
  path.join(nextApp, 'app/layout.js'),
  `import '@docx-editor.dev/core/styles/editor.css';
  export default function Layout({children}) { return <html><body>{children}</body></html>; }`
);
writeFileSync(
  path.join(nextApp, 'app/page.js'),
  'export default function Page() { return <p>DOCX conversion test</p>; }'
);
writeFileSync(
  path.join(nextApp, 'app/api/convert/route.js'),
  `
import { exportMarkdown } from '@docx-editor.dev/docx-to-markdown';
export const runtime = 'nodejs';
export async function POST(request) {
  const docxBytes = new Uint8Array(await request.arrayBuffer());
  const result = await exportMarkdown(docxBytes);
  return Response.json(result);
}`
);
// An app that also displays the editor needs its CSS bundled. Turbopack
// warns when the guide makes the whole core package external.
function nextConfig(file) {
  const match = readFileSync(file, 'utf8')
    .replaceAll('\r\n', '\n')
    .match(/```js\n(\/\/ next\.config\.mjs\n[\s\S]*?)```/);
  assert.ok(match, 'Missing Next.js configuration in ' + file);
  return match[1];
}
const guide = nextConfig(
  path.join(consumer, 'node_modules/@docx-editor.dev/docx-to-markdown/docs/integrations.md')
);
assert.equal(
  guide,
  nextConfig(path.join(root, 'docs/site/content/export/markdown/integrations.mdx'))
);
assert.ok(!guide.includes('@docx-editor.dev/core'), 'Keep the editor stylesheet in the bundle');
writeFileSync(path.join(nextApp, 'converter.mjs'), guide);

for (const [bundler, external] of [
  ['--webpack', true],
  ['--turbopack', true],
  ['--webpack', false],
]) {
  writeFileSync(
    path.join(nextApp, 'next.config.mjs'),
    `import converter from './converter.mjs';
export default {
  ...${external ? 'converter' : '{}'},
  output: 'standalone', outputFileTracingRoot: ${JSON.stringify(consumer)},
};`
  );

  rmSync(path.join(nextApp, '.next'), { recursive: true, force: true });
  run('node', [path.join(consumer, 'node_modules/next/dist/bin/next'), 'build', bundler], nextApp);
  const isolated = mkdtempSync(path.join(tmpdir(), 'markdown-standalone-'));
  let server;
  try {
    cpSync(path.join(nextApp, '.next/standalone'), isolated, { recursive: true });
    const port = await availablePort();
    server = spawn('node', ['markdown-next/server.js'], {
      cwd: isolated,
      stdio: 'inherit',
      env: { ...process.env, PORT: String(port), HOSTNAME: '127.0.0.1' },
    });
    const endpoint = `http://127.0.0.1:${port}/api/convert`;
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      if (server.exitCode !== null) throw new Error('Standalone server exited');
      try {
        await fetch(endpoint, { signal: AbortSignal.timeout(1000) });
        ready = true;
        break;
      } catch {
        await delay(100);
      }
    }
    assert.ok(ready, 'Standalone server did not start');
    const { readFile } = await import('node:fs/promises');
    const response = await fetch(endpoint, {
      method: 'POST',
      body: await readFile(fixture),
      signal: AbortSignal.timeout(30_000),
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    if (external) {
      assert.equal(result.pages.length, 15, 'Font regression changed page boundaries');
      assert.deepEqual(result.warnings, []);
      assert.ok(
        result.fontResolution.families.some(
          (family) => family.family === 'Calibri' && family.coverage === 'complete'
        )
      );
      assert.ok(result.pages.every((page, index) => page.number === index + 1 && page.markdown));
      console.log(`Markdown ${bundler}: 15 pages, complete bundled font coverage, no warnings`);
    } else {
      assert.ok(
        result.warnings.some(
          (warning) =>
            warning.code === 'font-origin-failed' &&
            warning.message.includes('@docx-editor.dev/docx-to-markdown to serverExternalPackages')
        ),
        'Missing fonts must explain the deployment fix'
      );
      assert.ok(result.warnings.some((warning) => warning.code === 'incomplete-font'));
      console.log('Markdown bundled Webpack: font failures are reported in the result');
    }
  } finally {
    if (server) await stopServer(server);
    rmSync(isolated, { recursive: true, force: true });
  }
}
