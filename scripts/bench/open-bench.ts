// Opening benchmark: bytes to the first visible text and to the finished layout, in Chromium.
// It can also measure the edits right after the open.
//
//   bun run bench:open                                  every generated document
//   bun run bench:open --case table-huge --profile      where the time goes, by stage and function
//   bun run bench:open --case table-huge --counts       exact calls per function
//   bun run bench:open --file path/to/document.docx     your own document
//   bun run bench:open --json > local/before.json       save a report (create local/ first)
//   bun run bench:open --compare local/before.json      compare with it
//
// See "Opening a document" in README.md.

import { chromium, type Browser, type CDPSession, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { readOoxmlPackage } from '../../packages/core/src/store/package/ooxml-package.ts';
import { OPEN_CASES } from './open-bench-cases.ts';
import {
  callCounts,
  profileWindow,
  sourceLocator,
  type CpuProfile,
  type ProfileWindow,
  type ScriptCallCounts,
} from './open-bench-profile.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const OUTPUT = join(ROOT, 'local/open-bench');
const DEFAULT_BUILD = join(OUTPUT, 'build');
const ORIGIN = 'http://localhost:5275';
/** Longer than any open or edit worth measuring, so a wait that never ends fails soon. */
const TIMEOUT_MS = 30_000;
/** Marks a directory that this command built, so a later build can replace it. */
const BUILD_MARKER = '.open-bench-build';

/** A command that cannot run as given. Its message says what to change. */
class UsageError extends Error {}

const HELP_HINT = 'Run bun run bench:open --help.';

const ARGUMENTS = {
  options: {
    case: { type: 'string' },
    file: { type: 'string', multiple: true },
    runs: { type: 'string', default: '3' },
    profile: { type: 'boolean', default: false },
    counts: { type: 'boolean', default: false },
    edit: { type: 'boolean', default: false },
    callers: { type: 'string' },
    top: { type: 'string' },
    jobs: { type: 'string', default: '1' },
    json: { type: 'boolean', default: false },
    compare: { type: 'string' },
    'keep-build': { type: 'string' },
    build: { type: 'string' },
    list: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
} as const;

function readArguments() {
  try {
    return parseArgs(ARGUMENTS).values;
  } catch (error) {
    console.error(`${(error as Error).message}. ${HELP_HINT}`);
    process.exit(1);
  }
}

const options = readArguments();

/** The functions that a profile and a list of counts show. */
const TOP = Number(options.top ?? 20);

const HELP = `Measure how long a document takes to open.

  --case <names>       Generated documents, separated by commas. Default: all. See --list.
  --file <path>        A document on disk. Repeat for more. Its name appears in the report.
  --runs <count>       Opens per document, each in a new browser. Default: 3. Reports medians.
  --profile            Add one open with the CPU profiler. Its timings are not reported.
  --callers <text>     With --profile, show who calls the functions that match the text.
  --counts             Add one open that counts calls. The counts don't depend on machine speed.
  --top <count>        With --profile or --counts, the functions to show. Default: 20.
  --jobs <count>       Documents to open at the same time, up to 4. Default: 1. More jobs finish
                       sooner but slow each other down: use them for layouts, counts, and
                       profiles, not to compare timings.
  --edit               After each open, measure typing, Enter, Backspace, and Undo. With
                       --profile, also profile each of these edits.
  --json               Print the report as JSON.
  --compare <report>   Compare with a saved JSON report. Fails if a layout differs.
  --keep-build <dir>   Build into this directory, to measure the same build again. It replaces
                       an earlier build there, and refuses a directory with other files.
  --build <dir>        Measure a kept build. Skips the build step.
  --list               List the generated documents.
`;

/** Timings in milliseconds from the last byte of the document. */
interface OpenSample {
  readonly firstText: number;
  /** The document takes edits. Later than the first text when a first page shows early. */
  readonly editable: number;
  readonly complete: number;
  /** The longest main-thread task: how long the page did not respond. */
  readonly longestTask: number;
  /** Task time above 50 ms, summed. */
  readonly blocked: number;
  readonly heapMb: number;
  readonly edits: Readonly<Record<string, number>>;
}

interface OpenFacts {
  readonly pages: number;
  /** A digest of every page record. Equal digests mean the same layout. */
  readonly layout: string;
  /** The engine's own numbers for this open, from its `document.open` diagnostic. */
  readonly engine: Readonly<Record<string, unknown>> | null;
  /** The work counters of the surface after the last pass. */
  readonly work: Readonly<Record<string, number>>;
}

export interface OpenReport {
  readonly name: string;
  readonly runs: number;
  readonly timings: Readonly<Record<string, number>>;
  readonly facts: OpenFacts;
  readonly profile?: OpenProfile;
  readonly counts?: Readonly<Record<string, number>>;
}

interface OpenProfile {
  /** Before the first text shows, and after it. */
  readonly first: ProfileWindow;
  readonly rest: ProfileWindow;
  /** One window per edit, from the key to the finished layout. */
  readonly edits: Readonly<Record<string, ProfileWindow>>;
}

interface EditTimes {
  pressed: number;
  /** When the first changed layout showed. Zero if the document refused the key. */
  shown: number;
  /** When the layout was finished, or when the wait for a change ended. */
  settled: number;
}

type ProbeWindow = Window & {
  openProbe: {
    tasks: { start: number; duration: number }[];
    firstText: number;
    editable: number;
    complete: number;
    pending(): boolean;
    frame(): Promise<void>;
  };
  editProbe?: EditTimes;
  __DOCX_OPEN_DIAGNOSTIC__?: Record<string, unknown>;
};

/** Runs in the page before any script. It records the first text and the finished layout. */
function installProbe(): void {
  const view = window as unknown as ProbeWindow;
  const tasks: { start: number; duration: number }[] = [];
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries())
      tasks.push({ start: entry.startTime, duration: entry.duration });
  }).observe({ type: 'longtask', buffered: true });
  // The time to show an edit ends at the paint. The engine continues its layout in a message after
  // that frame, and a timer or a message of the probe can run after a part of that work. A task
  // with this priority runs before both, in whatever order they were queued.
  const frame = () =>
    new Promise<void>((done) =>
      requestAnimationFrame(() => {
        void view.scheduler.postTask(done, { priority: 'user-blocking' });
      })
    );
  const pending = () =>
    !!document.querySelector('[data-docx-opening-preview], [data-docx-layout-pending]');
  const textVisible = () => {
    const page = document.querySelector('.docx-page[data-materialized="true"]');
    for (const span of page?.querySelectorAll('[data-paragraph-id][data-start]') ?? []) {
      if (!span.textContent?.trim()) continue;
      const box = span.getBoundingClientRect();
      if (box.width && box.height && box.top < innerHeight && box.bottom > 0) return true;
    }
    return false;
  };
  const probe = { tasks, firstText: 0, editable: 0, complete: 0, pending, frame };
  view.openProbe = probe;
  void (async () => {
    while (!textVisible()) await frame();
    probe.firstText = performance.now();
    const hook = () => window.__DOCX_EDITOR_E2E__;
    while (!hook()?.getEditor()?.surface) await frame();
    probe.editable = performance.now();
    // The layout with shaped text counts, not a preview with estimated widths.
    while (!hook()?.ready() || hook()!.fontMeasurer() !== 'shaped' || pending()) await frame();
    probe.complete = performance.now();
  })();
}

/**
 * Puts the caret at `at` of the document, and starts the wait for one key: to the first changed
 * layout, and to the finished layout. Content the editor locks, such as a table of contents,
 * refuses the key, so the wait for a change ends after two seconds.
 */
function armEdit(at: number | null): Promise<void> {
  const view = window as unknown as ProbeWindow;
  const { frame, pending } = view.openProbe;
  const hook = window.__DOCX_EDITOR_E2E__!;
  // A cell that a vertical merge covers holds an empty paragraph that nobody can click. The
  // step does not divide a row evenly, so the search does not stay in one column.
  if (at !== null)
    for (let step = 0; step < 50; step += 1)
      if ((hook.prepareEditBenchmark(at + step * 0.00037, 'edit')?.textLength ?? 0) > 0) break;
  return frame()
    .then(frame)
    .then(() => {
      const edit: EditTimes = { pressed: 0, shown: 0, settled: 0 };
      view.editProbe = edit;
      const revision = hook.layoutRevision();
      const follow = async () => {
        edit.pressed = performance.now();
        while (hook.layoutRevision() === revision && performance.now() - edit.pressed < 2000)
          await frame();
        if (hook.layoutRevision() !== revision) edit.shown = performance.now();
        while (pending()) await frame();
        edit.settled = performance.now();
      };
      addEventListener('keydown', () => void follow(), { once: true, capture: true });
    });
}

const EDITS: readonly (readonly [name: string, key: string, at: number | null])[] = [
  ['type at start', 'q', 0.01],
  ['Enter at start', 'Enter', null],
  ['Undo at start', 'Control+z', null],
  ['type in middle', 'q', 0.5],
  ['type again', 'w', null],
  ['Enter in middle', 'Enter', null],
  ['Backspace in middle', 'Backspace', null],
];

function buildExample(directory: string): void {
  const existing = statSync(directory, { throwIfNoEntry: false });
  if (existing && !existing.isDirectory())
    throw new UsageError(`${directory} is a file. Give --keep-build a directory.`);
  const entries = existing ? readdirSync(directory) : [];
  if (directory !== DEFAULT_BUILD && entries.length > 0 && !entries.includes(BUILD_MARKER))
    throw new UsageError(
      `${directory} holds files that are not a build of this command, and a build would delete ` +
        'them. Give --keep-build a new directory.'
    );
  process.stderr.write('Building the example...\n');
  // The marker comes first, so the next build can replace one that stopped.
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, BUILD_MARKER), '');
  for (const entry of entries)
    if (entry !== BUILD_MARKER) rmSync(join(directory, entry), { recursive: true });
  const vite = spawnSync(
    join(ROOT, 'examples/vite/node_modules/.bin/vite'),
    ['build', '--minify', 'false', '--sourcemap', '--outDir', directory, '--no-emptyOutDir'],
    { cwd: join(ROOT, 'examples/vite'), encoding: 'utf8' }
  );
  if (vite.error)
    throw new UsageError(`Vite did not start: ${vite.error.message}. Run bun install first.`);
  if (vite.status !== 0) throw new Error(`The build failed.\n${vite.stdout}\n${vite.stderr}`);
}

/** The file of a build for `url`, or undefined for a path that the build does not hold. */
function assetPath(build: string, url: string): string | undefined {
  const { pathname } = new URL(url);
  const path = resolve(build, `.${pathname === '/' ? '/index.html' : pathname}`);
  return path.startsWith(build + sep) && statSync(path, { throwIfNoEntry: false })?.isFile()
    ? path
    : undefined;
}

async function openPage(browser: Browser, build: string, bytes: Uint8Array): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
  });
  // Every request is answered here, so a document cannot reach the network.
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (new URL(url).origin !== ORIGIN) return route.abort();
    if (new URL(url).pathname === '/open-bench.docx')
      return route.fulfill({
        body: Buffer.from(bytes),
        contentType: 'application/octet-stream',
      });
    const path = assetPath(build, url);
    return path ? route.fulfill({ path }) : route.fulfill({ status: 404, body: '' });
  });
  await page.addInitScript(installProbe);
  return page;
}

type Recording = 'none' | 'profile' | 'counts';

interface OpenResult {
  readonly sample: OpenSample;
  readonly facts: OpenFacts;
  readonly profile?: OpenProfile;
  readonly counts?: Readonly<Record<string, number>>;
}

async function startRecording(session: CDPSession, recording: Recording): Promise<void> {
  if (recording === 'none') return;
  await session.send('Profiler.enable');
  if (recording === 'counts') {
    await session.send('Profiler.startPreciseCoverage', { callCount: true, detailed: false });
    return;
  }
  await session.send('Profiler.setSamplingInterval', { interval: 250 });
  await session.send('Profiler.start');
}

async function openOnce(
  name: string,
  build: string,
  bytes: Uint8Array,
  recording: Recording
): Promise<OpenResult> {
  const browser = await chromium.launch({
    headless: true,
    args: ['--enable-precise-memory-info', '--disable-background-networking'],
  });
  try {
    const page = await openPage(browser, build, bytes);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const session = await page.context().newCDPSession(page);
    await startRecording(session, recording);
    await page.goto(`${ORIGIN}/?perfE2e=1&fixture=open-bench.docx&reviewRail=1`, {
      waitUntil: 'commit',
    });
    const until = async (ready: () => boolean, what: string) => {
      await page.waitForFunction(ready, null, { timeout: TIMEOUT_MS }).catch(() => {
        throw new Error(`${name}: ${what} did not finish. ${errors.join(' ')}`.trim());
      });
    };
    await until(() => (window as unknown as ProbeWindow).openProbe.complete > 0, 'opening');
    const locate = sourceLocator((url) => assetPath(build, url));
    const raw =
      recording === 'profile'
        ? ((await session.send('Profiler.stop')).profile as unknown as CpuProfile)
        : undefined;
    const coverage =
      recording === 'counts'
        ? ((await session.send('Profiler.takePreciseCoverage'))
            .result as unknown as ScriptCallCounts[])
        : undefined;

    const opened = await page.evaluate(async () => {
      const view = window as unknown as ProbeWindow;
      const { tasks, firstText, editable, complete } = view.openProbe;
      const received = performance
        .getEntriesByType('resource')
        .find((entry) => new URL(entry.name).pathname === '/open-bench.docx')!;
      const from = (received as PerformanceResourceTiming).responseEnd;
      const long = tasks.filter(
        (task) => task.start + task.duration > from && task.start < complete
      );
      const surface = window.__DOCX_EDITOR_E2E__!.getEditor()!.surface!;
      const hash = async (text: string) => {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        return [...new Uint8Array(digest)]
          .map((byte) => byte.toString(16).padStart(2, '0'))
          .join('');
      };
      // Page by page: the records of a long document do not fit in one string.
      const pages = surface.layout().pages;
      let layout = '';
      for (const record of pages) layout = await hash(layout + JSON.stringify(record));
      return {
        profileFrom: from,
        firstTextAt: firstText,
        firstText: firstText - from,
        editable: editable - from,
        complete: complete - from,
        longestTask: Math.max(0, ...long.map((task) => task.duration)),
        blocked: long.reduce((sum, task) => sum + task.duration - 50, 0),
        heapMb:
          (performance as unknown as { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize /
          1e6,
        pages: pages.length,
        layout: layout.slice(0, 16),
        engine: view.__DOCX_OPEN_DIAGNOSTIC__ ?? null,
        work: { ...surface.state().perf } as Record<string, number>,
      };
    });

    const edits: Record<string, number> = {};
    const editProfiles: Record<string, ProfileWindow> = {};
    if (options.edit && recording !== 'counts') {
      for (const [label, key, at] of EDITS) {
        await page.evaluate(armEdit, at);
        if (raw) await session.send('Profiler.start');
        await page.keyboard.press(key);
        await until(() => ((window as unknown as ProbeWindow).editProbe?.settled ?? 0) > 0, label);
        const { shown, settled } = await page.evaluate(() => {
          const edit = (window as unknown as ProbeWindow).editProbe!;
          return { shown: edit.shown - edit.pressed, settled: edit.settled - edit.pressed };
        });
        if (raw) {
          const { profile } = await session.send('Profiler.stop');
          editProfiles[label] = profileWindow(profile as unknown as CpuProfile, locate);
          const file = `${name}.${label.replaceAll(' ', '-')}.cpuprofile`;
          writeFileSync(join(OUTPUT, file), JSON.stringify(profile));
        }
        if (shown > 0) {
          edits[label] = shown;
          edits[`${label}, all pages`] = settled;
        }
        await page.waitForTimeout(80);
      }
    }
    if (errors.length > 0) throw new Error(`${name}: ${errors[0]}`);

    let profile: OpenResult['profile'];
    if (raw) {
      writeFileSync(join(OUTPUT, `${name}.cpuprofile`), JSON.stringify(raw));
      // Both clocks count from their own start. The profile stops as the probe completes.
      const length = raw.timeDeltas.reduce((sum, delta) => sum + delta, 0) / 1000;
      const now = await page.evaluate(() => (window as unknown as ProbeWindow).openProbe.complete);
      const offset = Math.max(0, length - now);
      profile = {
        first: profileWindow(raw, locate, opened.profileFrom + offset, opened.firstTextAt + offset),
        rest: profileWindow(raw, locate, opened.firstTextAt + offset),
        edits: editProfiles,
      };
    }
    const readSource = (url: string) => {
      const path = url.startsWith(ORIGIN) ? assetPath(build, url) : undefined;
      return path && readFileSync(path, 'utf8');
    };
    const { firstText, editable, complete, longestTask, blocked, heapMb } = opened;
    const { pages, layout, engine, work } = opened;
    return {
      sample: { firstText, editable, complete, longestTask, blocked, heapMb, edits },
      facts: { pages, layout, engine, work },
      ...(profile ? { profile } : {}),
      ...(coverage ? { counts: callCounts(coverage, readSource, locate) } : {}),
    };
  } finally {
    await browser.close();
  }
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.floor(sorted.length / 2)]!);
}

async function measure(name: string, build: string, bytes: Uint8Array): Promise<OpenReport> {
  const runs = Number(options.runs);
  const results: OpenResult[] = [];
  for (let run = 0; run < runs; run += 1) results.push(await openOnce(name, build, bytes, 'none'));
  const layouts = new Set(results.map((result) => result.facts.layout));
  if (layouts.size > 1) throw new Error(`${name}: the layout differs between opens`);
  const timings: Record<string, number> = {};
  for (const key of [
    'firstText',
    'editable',
    'complete',
    'longestTask',
    'blocked',
    'heapMb',
  ] as const)
    timings[key] = median(results.map((result) => result.sample[key]));
  for (const key of Object.keys(results[0]!.sample.edits))
    timings[key] = median(results.map((result) => result.sample.edits[key]!));
  const profile = options.profile
    ? (await openOnce(name, build, bytes, 'profile')).profile
    : undefined;
  const counts = options.counts ? (await openOnce(name, build, bytes, 'counts')).counts : undefined;
  return {
    name,
    runs,
    timings,
    facts: results[0]!.facts,
    ...(profile ? { profile } : {}),
    ...(counts ? { counts } : {}),
  };
}

const share = (ms: number, of: number) => `${Math.round((ms / Math.max(1, of)) * 100)}%`;

function printWindow(title: string, window: ProfileWindow): void {
  const rows = (values: Readonly<Record<string, number>>, count = TOP) => {
    for (const [name, ms] of Object.entries(values).slice(0, count))
      console.log(
        `  ${ms.toFixed(1).padStart(9)} ms ${share(ms, window.busyMs).padStart(4)}  ${name}`
      );
  };
  console.log(`\n${title}: ${window.busyMs} ms of work\n\n  By stage`);
  rows(window.stages);
  if (options.callers) {
    const matches = Object.keys(window.total).filter((name) => name.includes(options.callers!));
    for (const name of matches.slice(0, 8)) {
      console.log(`\n  ${window.total[name]} ms inside ${name}, called by`);
      rows(window.callers[name] ?? {}, 8);
    }
    return;
  }
  console.log('\n  In the function itself');
  rows(window.self);
  console.log('\n  In the function and what it calls');
  rows(window.total, TOP * 2);
}

function printReport(report: OpenReport, before: OpenReport | undefined): void {
  const { timings, facts } = report;
  const cell = (key: string) => {
    const now = timings[key]!;
    const earlier = before?.timings[key];
    return earlier === undefined ? `${now}` : `${earlier} > ${now}`;
  };
  const columns = ['firstText', 'editable', 'complete', 'longestTask', 'blocked', 'heapMb'].map(
    (key) => `${key} ${cell(key)}`.padEnd(before ? 26 : 19)
  );
  console.log(`${report.name.padEnd(17)} ${columns.join('')} ${facts.pages} pages`);
  if (before && before.facts.layout !== facts.layout)
    console.log(`  The layout differs: ${before.facts.layout} > ${facts.layout}`);
  if (options.edit) {
    for (const [label] of EDITS)
      console.log(
        timings[label] === undefined
          ? `  ${label.padEnd(20)} no change: the document refused the key`
          : `  ${label.padEnd(20)} ${cell(label)} ms, all pages ${cell(`${label}, all pages`)} ms`
      );
  }
  if (report.profile) {
    printWindow('Before the first text', report.profile.first);
    printWindow('After the first text', report.profile.rest);
    for (const [label, window] of Object.entries(report.profile.edits))
      printWindow(`Edit: ${label}`, window);
  }
  if (report.counts) {
    console.log('\n  Calls');
    for (const [name, count] of Object.entries(report.counts).slice(0, TOP * 2)) {
      const earlier = before?.counts?.[name];
      console.log(
        `  ${String(count).padStart(10)}${earlier === undefined ? '' : ` (${earlier})`}  ${name}`
      );
    }
  }
}

/** The documents of a report that `--json` wrote. */
function readReport(path: string): OpenReport[] {
  let report: unknown;
  try {
    report = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    // The check below refuses it.
  }
  const valid =
    Array.isArray(report) &&
    report.every((entry) => typeof entry?.name === 'string' && entry.timings && entry.facts);
  if (!valid) throw new UsageError(`${path} is not a report of bun run bench:open --json.`);
  return report as OpenReport[];
}

async function main(): Promise<void> {
  if (options.help) return void console.log(HELP);
  if (options.list) {
    for (const [name, { about }] of Object.entries(OPEN_CASES)) console.log(name.padEnd(17), about);
    return;
  }
  const runs = Number(options.runs);
  if (!Number.isSafeInteger(runs) || runs < 1)
    throw new UsageError('--runs needs a positive count');
  const jobs = Number(options.jobs);
  if (!Number.isSafeInteger(jobs) || jobs < 1 || jobs > 4)
    throw new UsageError('--jobs needs a count from 1 to 4');
  if (!Number.isSafeInteger(TOP) || TOP < 1) throw new UsageError('--top needs a positive count');
  if (options.top !== undefined && !options.profile && !options.counts)
    throw new UsageError('--top needs --profile or --counts');
  if (options.callers !== undefined && !options.profile)
    throw new UsageError('--callers needs --profile');
  if (options.build !== undefined && options['keep-build'] !== undefined)
    throw new UsageError('--build measures a kept build, and --keep-build makes one. Give one.');
  const names =
    options.case?.split(',').map((name) => name.trim()) ??
    (options.file ? [] : Object.keys(OPEN_CASES));
  for (const name of names)
    if (!Object.hasOwn(OPEN_CASES, name))
      throw new UsageError(
        `No generated document is named "${name}". Run bun run bench:open --list.`
      );
  const files = options.file ?? [];
  for (const path of [...files, ...(options.compare ? [options.compare] : [])])
    if (!statSync(resolve(path), { throwIfNoEntry: false })?.isFile())
      throw new UsageError(`There is no file at ${resolve(path)}.`);
  for (const path of files) {
    // The page waits for a layout, so a file that the engine refuses would only time out.
    const read = readOoxmlPackage(new Uint8Array(readFileSync(resolve(path))));
    if (!read.ok) throw new UsageError(`${resolve(path)} is not a document: ${read.reason}.`);
  }
  const before = options.compare ? readReport(resolve(options.compare)) : [];
  mkdirSync(OUTPUT, { recursive: true });
  const build = options.build
    ? resolve(options.build)
    : resolve(options['keep-build'] ?? DEFAULT_BUILD);
  if (!options.build) buildExample(build);
  else if (!assetPath(build, ORIGIN)) throw new UsageError(`There is no build in ${build}.`);

  const documents = [
    ...names.map((name) => ({ name, bytes: () => OPEN_CASES[name]!.build() })),
    ...files.map((path) => ({
      // Two files can share a name in different folders.
      name: files.some((other) => other !== path && basename(other) === basename(path))
        ? path
        : basename(path, '.docx'),
      bytes: () => new Uint8Array(readFileSync(resolve(path))),
    })),
  ];
  const reports: OpenReport[] = [];
  let failed = false;
  const queue = [...documents];
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      try {
        const report = await measure(next.name, build, next.bytes());
        const earlier = before.find((entry) => entry.name === report.name);
        reports.push(report);
        if (earlier && earlier.facts.layout !== report.facts.layout) failed = true;
        if (!options.json) printReport(report, earlier);
        if (options.compare && !earlier)
          console.error(`  ${options.compare} has no document named "${report.name}".`);
      } catch (error) {
        failed = true;
        console.error(error instanceof Error ? error.message : error);
      }
    }
  };
  await Promise.all(Array.from({ length: jobs }, work));
  if (options.json) console.log(JSON.stringify(reports, null, 2));
  if (failed) process.exitCode = 1;
}

if (import.meta.main)
  await main().catch((error: unknown) => {
    if (!(error instanceof UsageError)) throw error;
    console.error(error.message);
    process.exitCode = 1;
  });
