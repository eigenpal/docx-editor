/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Exercise packed artifacts outside workspace aliases. Build PDF, Pro, and Markdown first.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { strToU8, zipSync } from 'fflate';
import { availablePort, stopServer } from '../../../scripts/consumer-server.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const temporary = mkdtempSync(path.join(tmpdir(), 'pdf-consumer-'));
const packs = path.join(temporary, 'packs');
const consumer = path.join(temporary, 'consumer');
function run(command, args, cwd = consumer) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 180_000 });
  if (result.error || result.status !== 0)
    throw new Error(`${command} failed: ${result.error ?? result.stderr}\n${result.stdout}`);
  return result.stdout;
}
function runConsumer(script) {
  // Keep the CommonJS entry usable on the minimum Node.js versions. Recent Node.js
  // versions can hide a require() of an ES module by loading it synchronously.
  const flags =
    script.endsWith('.cjs') &&
    process.allowedNodeEnvironmentFlags.has('--no-experimental-require-module')
      ? ['--no-experimental-require-module']
      : [];
  process.stdout.write(run('node', [...flags, script]));
}
try {
  mkdirSync(packs);
  mkdirSync(consumer);
  const tarballs = [
    'i18n',
    'core',
    'fonts',
    'docx-to-markdown',
    'pro',
    'docx-to-pdf',
  ].map((name) => {
    const [packed] = JSON.parse(
      run('npm', ['pack', path.join(root, 'packages', name), '--json', '--pack-destination', packs])
    );
    assert.ok(packed.filename);
    if (name === 'docx-to-pdf') {
      for (const guide of ['api', 'fonts', 'integrations', 'markdown-contract']) {
        assert.ok(
          packed.files.some((file) => file.path === `docs/${guide}.md`),
          `Packed PDF package omits docs/${guide}.md`
        );
      }
      // The CJK face ships in its own package, not in this one.
      assert.ok(
        !packed.files.some((file) => /cjk/i.test(file.path)),
        'Packed PDF package carries a CJK asset'
      );
    }
    return path.join(packs, packed.filename);
  });
  // Packed now, installed only after the conversions without it.
  const [cjkPacked] = JSON.parse(
    run('npm', [
      'pack',
      path.join(root, 'packages/fonts-cjk'),
      '--json',
      '--pack-destination',
      packs,
    ])
  );
  for (const file of [
    'assets/NotoSansCJKjp-Regular.otf',
    'licenses/NotoSansCJK-OFL.txt',
    'LICENSE',
    'README.md',
  ])
    assert.ok(
      cjkPacked.files.some((entry) => entry.path === file),
      `Packed CJK font package omits ${file}`
    );
  writeFileSync(
    path.join(consumer, 'package.json'),
    JSON.stringify({ private: true, type: 'module' })
  );
  run('npm', [
    'install',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    ...tarballs,
    '@types/node@22',
  ]);
  // Keep the guard even on runtimes without --no-experimental-require-module.
  const cjs = path.join(consumer, 'node_modules/@docx-editor.dev/docx-to-pdf/dist/index.cjs');
  assert.doesNotMatch(
    readFileSync(cjs, 'utf8'),
    /\brequire\(\s*['"]fontkit['"]\s*\)/,
    'Node.js 20.16 and 22.3 cannot load the ES module fontkit through require()'
  );
  const files = {
    '[Content_Types].xml':
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>',
    '_rels/.rels':
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="doc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml':
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Installed PDF conversion</w:t></w:r></w:p></w:body></w:document>',
  };
  writeFileSync(
    path.join(consumer, 'document.docx'),
    zipSync(Object.fromEntries(Object.entries(files).map(([name, xml]) => [name, strToU8(xml)])))
  );
  writeFileSync(
    path.join(consumer, 'cjk.docx'),
    zipSync(
      Object.fromEntries(
        Object.entries({
          ...files,
          'word/document.xml':
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="MS Mincho" w:eastAsia="MS Mincho"/></w:rPr><w:t>日本語 中文 한국어</w:t></w:r></w:p></w:body></w:document>',
        }).map(([name, xml]) => [name, strToU8(xml)])
      )
    )
  );
  const program = `
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { exportMarkdownFrom } from '@docx-editor.dev/docx-to-markdown';
import {
  createFontSource, defineFontResolver, exportPdf, openDocumentForExport, exportPdfFrom, PdfDocumentOpenError,
  PdfOutputLimitError, PdfPageLimitError, PdfEncodingError, ExportResourceError,
  type PdfExportOptions, type PdfExportResult, type PdfExportTimings,
  type PdfFontsSource, type ExportFontResolutionReport,
} from '@docx-editor.dev/docx-to-pdf';
async function main() {
  assert.equal(typeof createFontSource, 'function');
  const fonts: PdfFontsSource = defineFontResolver(() => ({ sources: [] }));
  const options: PdfExportOptions = { fonts, useSystemFonts: false, maxPages: 1 };
  const source = await readFile('document.docx');
  const opened = await openDocumentForExport(source, { fonts, useSystemFonts: false });
  assert.ok(opened.ok);
  try {
    const sharedPdf = await exportPdfFrom(opened.session);
    const sharedMarkdown = await exportMarkdownFrom(opened.session);
    assert.equal(sharedPdf.pageCount, sharedMarkdown.pages.length);
    assert.equal(sharedPdf.displayMode, sharedMarkdown.pagination.displayMode);
    assert.equal(sharedPdf.fontResolution, sharedMarkdown.fontResolution);
    assert.ok(sharedMarkdown.markdown.includes('Installed PDF conversion'));
  } finally { opened.session.dispose(); }
  await assert.rejects(exportPdfFrom(opened.session), (error: unknown) =>
    error instanceof ExportResourceError && error.code === 'disposed');
  const result: PdfExportResult = await exportPdf(source, options);
  const timings: PdfExportTimings = result.timings;
  const report: ExportFontResolutionReport = result.fontResolution;
  assert.equal(Buffer.from(result.bytes.subarray(0, 5)).toString(), '%PDF-');
  assert.equal(result.pageCount, 1);
  // The built package inlines its own version into the PDF Producer.
  const { PDFDocument } = await import('pdf-lib');
  const info = await PDFDocument.load(result.bytes, { updateMetadata: false });
  assert.equal(info.getProducer(), 'EigenPal docx-editor.dev ${version}');
  assert.equal(result.diagnostics.length, 0);
  assert.ok(timings.openMs >= 0 && report.families.length > 0);
  const response = new Response(new Uint8Array(result.bytes), {
    headers: { 'Content-Type': 'application/pdf' },
  });
  assert.equal((await response.arrayBuffer()).byteLength, result.bytes.byteLength);
  await assert.rejects(exportPdf(source, { ...options, maxOutputBytes: 1 }), (error: unknown) =>
    error instanceof PdfOutputLimitError && error instanceof PdfEncodingError &&
    error.code === 'outputTooLarge' && error.limit === 1);
  await assert.rejects(exportPdf(new Uint8Array([1])), PdfDocumentOpenError);
  await assert.rejects(exportPdf(source, { signal: AbortSignal.abort() }), ExportResourceError);
  assert.ok(new PdfPageLimitError(1, 2) instanceof RangeError);
  console.log('Packed PDF consumer passed');
}
void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
`;
  for (const extension of ['mts', 'cts']) {
    writeFileSync(path.join(consumer, `convert.${extension}`), program);
    writeFileSync(
      path.join(consumer, `tsconfig.${extension}.json`),
      JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          lib: ['ES2022'],
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          strict: true,
          skipLibCheck: false,
          types: ['node'],
          outDir: 'out',
        },
        files: [`convert.${extension}`],
      })
    );
    run('node', [
      path.join(root, 'node_modules/typescript/bin/tsc'),
      '-p',
      `tsconfig.${extension}.json`,
    ]);
    runConsumer(`out/convert.${extension === 'mts' ? 'mjs' : 'cjs'}`);
  }
  // CJK text, from both module systems: without the optional font package, then with it.
  const cjk = (installed) => `
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
async function main(pdf) {
  const source = readFileSync('cjk.docx');
  const options = { useSystemFonts: false };
  if (${installed}) {
    const result = await pdf.exportPdf(source, options);
    // The CJK face draws MS Mincho: reported as information, which strict accepts.
    assert.deepEqual(
      result.diagnostics.filter((d) => d.severity !== 'information'),
      []
    );
    const mincho = result.fontResolution.families.find((family) => family.family === 'MS Mincho');
    assert.equal(mincho.faces[0].sourceFamily, 'Noto Sans CJK JP');
    // The worker pool finds its worker file in the installed package from both module systems.
    const pool = pdf.createPdfExportPool({ workers: 1 });
    try {
      const pooled = await pool.exportPdf(source, options);
      assert.equal(pooled.pageCount, result.pageCount);
    } finally {
      await pool.close();
    }
  } else {
    const result = await pdf.exportPdf(source, options);
    const missing = result.diagnostics.filter((d) => d.code === 'missing-glyph');
    assert.ok(missing.length > 0, JSON.stringify(result.diagnostics));
    for (const d of missing) assert.match(d.message, /install @docx-editor\\.dev\\/fonts-cjk/);
    await assert.rejects(
      pdf.exportPdf(source, { ...options, fidelityPolicy: 'strict' }),
      pdf.PdfFidelityError
    );
  }
}
`;
  for (const installed of [false, true]) {
    if (installed)
      run('npm', [
        'install',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        path.join(packs, cjkPacked.filename),
      ]);
    writeFileSync(
      path.join(consumer, 'cjk.cjs'),
      `${cjk(installed)}main(require('@docx-editor.dev/docx-to-pdf')).then(() => console.log('Packed PDF CJK (cjs, installed: ${installed}) passed'));`
    );
    writeFileSync(
      path.join(consumer, 'cjk.mjs'),
      `import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\n${cjk(installed)}await main(await import('@docx-editor.dev/docx-to-pdf'));\nconsole.log('Packed PDF CJK (esm, installed: ${installed}) passed');`
    );
    for (const script of ['cjk.cjs', 'cjk.mjs']) runConsumer(script);
  }
  // A Next.js route set up as docs/integrations.md says: the converter external, built by
  // Turbopack (the default) and webpack, then served, with one conversion direct and one through
  // the worker pool. Node.js alone does not catch what a bundler reads: 2.45.0 passed every check
  // above while Turbopack refused to build any app that imported it.
  const app = path.join(temporary, 'next-app');
  mkdirSync(path.join(app, 'app/api/convert'), { recursive: true });
  writeFileSync(
    path.join(app, 'package.json'),
    JSON.stringify({ private: true, scripts: { build: 'next build' } })
  );
  run(
    'npm',
    [
      'install',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      ...tarballs,
      'next',
      'react',
      'react-dom',
    ],
    app
  );
  // Exercise the configurations that consumers copy from the packed guide.
  const configs = (file) =>
    [
      ...readFileSync(file, 'utf8')
        .replaceAll('\r\n', '\n')
        .matchAll(/```js\n(\/\/ next\.config\.mjs\n[\s\S]*?)```/g),
    ].map((match) => match[1]);
  const guide = configs(
    path.join(app, 'node_modules/@docx-editor.dev/docx-to-pdf/docs/integrations.md')
  );
  assert.equal(guide.length, 2);
  assert.deepEqual(
    guide,
    configs(path.join(root, 'docs/site/content/export/pdf/integrations.mdx'))
  );
  writeFileSync(path.join(app, 'next.config.mjs'), guide[0]);
  writeFileSync(
    path.join(app, 'app/layout.js'),
    'export default function Layout({ children }) {\n  return <html lang="en"><body>{children}</body></html>;\n}\n'
  );
  writeFileSync(
    path.join(app, 'app/page.js'),
    'export default function Page() {\n  return null;\n}\n'
  );
  writeFileSync(
    path.join(app, 'app/api/convert/route.js'),
    `import { createPdfExportPool, exportPdf } from '@docx-editor.dev/docx-to-pdf';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request) {
  const source = new Uint8Array(await request.arrayBuffer());
  const options = { useSystemFonts: false, fidelityPolicy: 'strict' };
  const direct = await exportPdf(source, options);
  const pool = createPdfExportPool({ workers: 1 });
  try {
    const pooled = await pool.exportPdf(source, options);
    return Response.json({ direct: direct.pageCount, pooled: pooled.pageCount });
  } finally {
    await pool.close();
  }
}
`
  );
  const nextEnv = { ...process.env, NEXT_TELEMETRY_DISABLED: '1' };
  const nextBin = path.join(app, 'node_modules/next/dist/bin/next');
  function buildNext(...args) {
    const built = spawnSync(process.execPath, [nextBin, ...args], {
      cwd: app,
      env: nextEnv,
      encoding: 'utf8',
      timeout: 300_000,
    });
    if (built.error || built.status !== 0)
      throw new Error(
        `next ${args.join(' ')} failed: ${built.error ?? ''}\n${built.stdout}\n${built.stderr}`
      );
  }
  async function checkRoute(cwd, args, documents) {
    const port = await availablePort();
    const server = spawn(process.execPath, args, {
      cwd,
      env: { ...nextEnv, PORT: String(port), HOSTNAME: '127.0.0.1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    server.stdout.on('data', (chunk) => (log += chunk));
    server.stderr.on('data', (chunk) => (log += chunk));
    try {
      const url = `http://127.0.0.1:${port}/api/convert`;
      const deadline = Date.now() + 90_000;
      while (true) {
        try {
          // Wait for the server without retrying a failed conversion.
          await fetch(`http://127.0.0.1:${port}/`, {
            method: 'HEAD',
            signal: AbortSignal.timeout(5000),
          });
          break;
        } catch (error) {
          if (server.exitCode !== null || Date.now() >= deadline)
            throw new Error(`Next.js server never answered\n${log}`, { cause: error });
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
      for (const file of documents) {
        const response = await fetch(url, {
          method: 'POST',
          body: readFileSync(path.join(consumer, file)),
          signal: AbortSignal.timeout(60_000),
        });
        const text = await response.text();
        assert.equal(response.status, 200, `${file}: ${text}\n${log}`);
        assert.deepEqual(JSON.parse(text), { direct: 1, pooled: 1 });
      }
    } finally {
      await stopServer(server);
    }
  }

  buildNext('build', '--webpack');
  buildNext('build');
  await checkRoute(app, [nextBin, 'start', '--hostname', '127.0.0.1'], ['document.docx']);

  // Keep the deployed server outside the app. Otherwise Node can find a missing
  // optional font package in the development installation above .next/standalone.
  run(
    'npm',
    [
      'install',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      path.join(packs, cjkPacked.filename),
    ],
    app
  );
  writeFileSync(path.join(app, 'next.config.mjs'), guide[1]);
  buildNext('build');
  const deployed = path.join(temporary, 'deployed');
  renameSync(path.join(app, '.next/standalone'), deployed);
  await checkRoute(deployed, ['server.js'], ['document.docx', 'cjk.docx']);
  console.log(
    'Packed PDF Next.js consumer (Turbopack and webpack, direct and pool, standalone CJK) passed'
  );
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
