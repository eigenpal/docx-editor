#!/usr/bin/env node
// Compare two production builds of examples/vite. See scripts/bench/README.md.
import { typeInDocument } from './layout-paint-typing.mjs';
import { chromium } from '@playwright/test';
import { readFile, realpath } from 'node:fs/promises';
import { basename, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    before: { type: 'string' },
    after: { type: 'string' },
    runs: { type: 'string', default: '3' },
    type: { type: 'string' },
    tracked: { type: 'boolean', default: false },
    mode: { type: 'string', default: 'editor' },
    channel: { type: 'string', default: 'chrome' },
    'open-only': { type: 'boolean' },
  },
});
const runs = Number(values.runs);
if (
  !values.before ||
  !values.after ||
  !Number.isSafeInteger(runs) ||
  runs <= 0 ||
  (values.tracked && (!values.type || values.type === 'enter')) ||
  (values.type !== undefined &&
    !['body', 'cell', 'field', 'start', 'first-cell', 'enter'].includes(values.type)) ||
  !['editor', 'page'].includes(values.mode)
) {
  throw new Error(
    'Use --before DIR --after DIR [--mode editor|page] [--runs N] [--type enter | --type body|cell|field|start|first-cell [--tracked]] [files...]'
  );
}

const builds = await Promise.all([values.before, values.after].map((path) => realpath(path)));
const header = await readFile('e2e/fixtures/repeated-table-header.docx');
const files = positionals.length
  ? positionals
  : [
      'e2e/fixtures/typing-perf-521pp.docx',
      'e2e/fixtures/floating-table-full-width-paginates.docx',
      'e2e/fixtures/list-pagination-break.docx',
      'generated-table',
    ];

// Expand only the repository fixture. Local inputs go straight to the editor's bounded reader.
// ECMA-376 Part 1, 17.4.37 w:tbl (CT_Tbl), §17.4.78 w:tr (CT_Row),
// §17.4.49 w:tblHeader (CT_OnOff), §17.4.65 w:tc (CT_Tc), and
// §17.4.57 w:tblpPr (CT_TblPPr). Both variants use the same rows.
function generatedTable(floating) {
  const parts = unzipSync(header);
  const xml = strFromU8(parts['word/document.xml']);
  const start = xml.indexOf('<w:tbl>');
  const grid = xml.indexOf('<w:tblGrid>', start);
  const end = xml.indexOf('</w:tbl>', grid);
  if (start < 0 || grid < 0 || end < 0) throw new Error('Unexpected table fixture');
  const properties = xml.slice(start, grid);
  const rows = Array.from({ length: 2001 }, (_, i) => {
    const cells =
      i === 0
        ? ['Entry', 'Category', 'Location', 'Status']
        : [
            i,
            ['Agriculture', 'Energy', 'Water', 'Buildings'][i % 4],
            i % 2 ? 'Ward ' + ((i * 31) % 109) : 'District ' + (i % 77),
            ['Open', 'On hold', 'Accepted', 'Reviewed', 'Closed'][i % 5],
          ];
    const properties = i ? '' : '<w:trPr><w:tblHeader/></w:trPr>';
    return (
      '<w:tr>' +
      properties +
      cells
        .map(
          (value) =>
            '<w:tc><w:tcPr><w:tcW w:w="2250" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>' +
            value +
            '</w:t></w:r></w:p></w:tc>'
        )
        .join('') +
      '</w:tr>'
    );
  });
  parts['word/document.xml'] = strToU8(
    xml.slice(0, start) +
      (floating ? properties : properties.replace(/<w:tblpPr[^>]+\/>/, '')) +
      '<w:tblGrid>' +
      '<w:gridCol w:w="2250"/>'.repeat(4) +
      '</w:tblGrid>' +
      rows.join('') +
      xml.slice(end)
  );
  return Buffer.from(zipSync(parts));
}

// Playwright runs this in the browser, outside the measured intervals.
async function checkOutput() {
  const surface = window.__DOCX_EDITOR_E2E__.getEditor().surface;
  const pages = surface.layout().pages.length;
  // Keep document content in the page. Return only digests and timings.
  const digest = async (value) => {
    const text = JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? String(v) : v));
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
  };
  const pageHashes = [];
  for (const p of surface.layout().pages) pageHashes.push(await digest(p));
  const spans = [
    ...document.querySelectorAll('.docx-page[data-materialized="true"] [data-paragraph-id]'),
  ].map((el) => [
    el.dataset.paragraphId,
    el.dataset.start,
    el.textContent,
    el.style.left,
    el.style.top,
    el.style.width,
    el.style.height,
  ]);
  return {
    pages,
    layout: await digest(pageHashes),
    visibleText: await digest(spans),
    review: await digest(surface.session.reviewItems()),
  };
}

async function measure(page, root, bytes, warmup) {
  const origin = 'http://127.0.0.1';
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // Fulfil local requests inside Playwright. No HTTP server or external requests.
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/warm.docx') return route.fulfill({ body: header });
    if (url.pathname === '/measure.docx') return route.fulfill({ body: bytes });
    const name = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
    const path = await realpath(resolve(root, '.' + name)).catch(() => null);
    if (!path || !path.startsWith(root + sep)) return route.fulfill({ status: 404 });
    return route.fulfill({ path });
  });
  const editorLoad = values.mode === 'editor';
  await page.goto(
    origin + '/?perfE2e=1&reviewRail=0&fixture=' + (editorLoad ? 'warm' : 'measure') + '.docx',
    { waitUntil: 'domcontentloaded' }
  );
  const result = await page.evaluate(
    async ({ editorLoad, paint }) => {
      const editor = () => window.__DOCX_EDITOR_E2E__?.getEditor();
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      async function settled(start, oldSurface) {
        let readyFrames = 0;
        while (performance.now() - start < 60000) {
          await frame();
          const e = editor();
          const fonts = e?.fontMeasurement();
          const ready =
            e?.surface &&
            e.surface !== oldSurface &&
            !e.snapshot().isOpening &&
            fonts.measurer === 'shaped' &&
            !fonts.resolving &&
            document.fonts.status === 'loaded' &&
            !document.querySelector('[data-docx-layout-pending],[data-docx-opening-preview]') &&
            document.querySelector('.docx-page[data-materialized="true"]') &&
            [...document.querySelectorAll('.docx-page img')].every(
              (img) => img.complete && img.naturalWidth
            ) &&
            ![...document.querySelectorAll('.docx-drawing-placeholder-label')].some(
              (el) => el.textContent === 'Loading image'
            );
          readyFrames = ready ? readyFrames + 1 : 0;
          if (readyFrames === 2) return performance.now() - start;
        }
        throw new Error('Document did not settle');
      }

      let start = 0;
      let oldSurface;
      if (editorLoad) {
        await settled(0);
        const buffer = await (await fetch('/measure.docx')).arrayBuffer();
        oldSurface = editor().surface;
        start = performance.now();
        editor().load(buffer);
      }
      const openMs = await settled(start, oldSurface);
      // Let deferred fonts and images finish before checking output or timing interaction.
      await new Promise((resolve) => setTimeout(resolve, 350));
      const e = editor();
      const surface = e.surface;
      const pages = surface.layout().pages.length;
      const scroller = document.querySelector('.docx-editor__scroll-container');
      const jumpMs = [],
        zoomMs = [];
      if (paint && pages > 1) {
        const original = e.snapshot().zoom;
        for (let i = 1; i <= 12; i++) {
          const index = Math.round(((pages - 1) * ((i * 7) % 12)) / 11);
          const t = performance.now();
          if (!surface.revealPage(index, { block: 'start', behavior: 'instant' }))
            throw new Error('Page reveal failed');
          // Include synchronous style and layout work in both measurements.
          void scroller.offsetHeight;
          jumpMs.push(performance.now() - t);
          if (document.querySelectorAll('.docx-page')[index]?.dataset.materialized !== 'true')
            throw new Error('Page not materialized');
        }
        await frame();
        await frame();
        for (let i = 0; i < 12; i++) {
          await frame();
          const t = performance.now();
          if (!e.setZoom(i % 2 ? original : original * 1.1).ok) throw new Error('Zoom refused');
          void scroller.offsetHeight;
          zoomMs.push(performance.now() - t);
        }
      }
      await frame();
      await frame();
      if (e.surface !== surface || surface.layout().pages.length !== pages)
        throw new Error('Layout changed during the measurement');
      const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
      return { openMs, jumpMs: mean(jumpMs), zoomMs: mean(zoomMs) };
    },
    { editorLoad, paint: !warmup && !values['open-only'] }
  );
  result.checks = await page.evaluate(checkOutput);
  if (!warmup && values.type) {
    const keys = await typeInDocument(page, values.type, values.tracked);
    const edited = await page.evaluate(checkOutput);
    Object.assign(result.checks, {
      editedPages: edited.pages,
      editedLayout: edited.layout,
      editedVisibleText: edited.visibleText,
      editedReview: edited.review,
    });
    result.keys = keys;
    result.domMs = median(keys, 'domMs');
    result.frameMs = median(keys, 'frameMs');
  }
  if (errors.length) throw new Error(errors.join('\n'));
  return result;
}

function median(samples, key) {
  const a = samples.map((s) => s[key]).sort((x, y) => x - y);
  return a[0] === null
    ? null
    : (a[Math.floor(a.length / 2)] + a[Math.floor((a.length - 1) / 2)]) / 2;
}

const metrics = ['openMs', 'jumpMs', 'zoomMs', ...(values.type ? ['domMs', 'frameMs'] : [])];
const browser = await chromium.launch({
  channel: values.channel === 'headless-shell' ? undefined : values.channel,
  args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
});
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
  const cases = [];
  for (const [index, file] of ['examples/vite/public/sample.docx', ...files].entries()) {
    const synthetic = file === 'generated-table' || file === 'generated-floating-table';
    const bytes = synthetic
      ? generatedTable(file === 'generated-floating-table')
      : await readFile(file);
    const samples = [[], []];
    const warmup = index === 0;
    for (let round = 0; round < (warmup ? 1 : runs); round++) {
      for (const variant of (round + index) % 2 ? [0, 1] : [1, 0]) {
        const page = await context.newPage();
        try {
          samples[variant].push(await measure(page, builds[variant], bytes, warmup));
        } catch (cause) {
          const build = variant === 0 ? 'before' : 'after';
          throw new Error(`${basename(file)}, ${build}, run ${round + 1}`, { cause });
        } finally {
          await page.close();
        }
      }
    }
    if (warmup) continue;
    const reference = samples[0][0].checks;
    const mismatches = Object.keys(reference).filter((key) =>
      samples.flat().some(({ checks }) => checks[key] !== reference[key])
    );
    if (mismatches.length) {
      process.exitCode = 1;
      console.error('Output mismatch', basename(file), mismatches.join(', '));
    }
    const [before, after] = samples.map((group) =>
      Object.fromEntries(metrics.map((key) => [key, median(group, key)]))
    );
    const [baseline, candidate] = samples.map((group) =>
      group.map(({ checks, ...timings }) => ({
        ...timings,
        ...(mismatches.length ? { checks } : {}),
      }))
    );
    const item = {
      file: basename(file),
      pages: reference.pages,
      mismatches,
      before,
      after,
      samples: { before: baseline, after: candidate },
    };
    cases.push(item);
    console.error(item.file, before.openMs.toFixed(1), after.openMs.toFixed(1));
  }
  const improvement = {};
  for (const key of metrics) {
    const sum = (variant) => cases.reduce((total, item) => total + (item[variant][key] ?? 0), 0);
    improvement[key] = sum('before') ? 100 * (1 - sum('after') / sum('before')) : null;
  }
  console.log(
    JSON.stringify(
      {
        browser: browser.version(),
        runs,
        mode: values.mode,
        type: values.type,
        tracked: values.tracked,
        cases,
        improvement,
      },
      null,
      2
    )
  );
} finally {
  await browser.close();
}
