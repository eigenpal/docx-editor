import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { reads } from './read-registry.ts';
import { fixture, runPair } from './read-scenarios.ts';
import { readWarnings } from './read-warnings.ts';
import { createCoverageRead, fullCoverageIds, MAX_RETAINED_TOC_IDS } from './read-spike.ts';
import { nodeIndexTestRecorder } from '../../packages/core/src/store/package/ooxml-edit.ts';
import { withFieldResultsMode } from '../../packages/core/src/store/package/field-result-mode.ts';
import {
  createFixedMeasurer,
  layoutSemanticDocument,
} from '../../packages/core/src/layout/index.ts';
import {
  documentOrder,
  documentOrderIndex,
  indexPositions,
  paragraphIndexIn,
} from '../../packages/core/src/layout/document-order.ts';
const layoutOf = (part: ReturnType<typeof fixture>) =>
  layoutSemanticDocument(part, 1, { measurer: createFixedMeasurer(6, 14) });

test('each registered owner exports the read and has a test', async () => {
  const root = resolve(import.meta.dir, '../../packages/core/src');
  const owners = new Set<string>();
  for (const read of Object.values(reads)) {
    const [file, name] = read.owner.split('#');
    expect(owners.has(read.owner), read.owner).toBe(false);
    owners.add(read.owner);
    const module = await import(resolve(root, file!));
    expect(typeof module[name!], read.owner).toBe('function');
    expect(await Bun.file(resolve(root, read.test)).exists(), read.test).toBe(true);
  }
});

test('the lint suggestions reuse the existing body index and preserve misses', () => {
  const layout = layoutOf(fixture(1, 16));
  const order = documentOrder(layout);
  expect(indexPositions(order)).toBe(documentOrderIndex(layout));
  for (const id of [...order, 'missing']) {
    expect(paragraphIndexIn(order, id)).toBe(order.indexOf(id));
    expect(indexPositions(order).has(id)).toBe(order.includes(id));
  }
});

test('both TOC variants enforce one navigation pass through edits and history', () => {
  const trial = runPair(false);
  expect(trial.filter((r) => r.variant === 'current').map((r) => r.step)).toEqual([
    'cold',
    'edit',
    'undo',
    'redo',
  ]);
  const rows = trial.filter((row) => row.variant === 'spike');
  expect(readWarnings(trial).filter((w) => w.severity === 'regression')).toEqual([]);
  expect(rows.map((row) => row.step)).toEqual(['cold', 'edit', 'undo', 'redo']);
  expect(rows.map((row) => row.toc.plans)).toEqual([1, 1, 0, 0]);
  for (const {
    pages,
    toc,
    front,
    chain,
    repeat,
    totalPageReads,
    maxReadsPerPage,
    retentionFallbacks,
  } of trial) {
    expect(retentionFallbacks).toBe(0);
    expect(totalPageReads).toBe(pages);
    expect(maxReadsPerPage).toBe(1);
    expect(repeat.pageReads).toBe(0);
    expect(toc).not.toHaveProperty('ms');
    expect(toc.removed).toBeGreaterThan(0);
    expect(toc.indexBuilds).toBe(0);
    expect(toc.indexVisits).toBe(0);
    expect(pages).toBeGreaterThan(1);
    expect(front.pageReads).toBe(1);
    expect(chain.pageReads).toBe(2);
  }
});

test('work checks reject invalid measurements in later rows', () => {
  const rows = runPair(false);
  const last = rows.at(-1)!;
  for (const fragments of [NaN, -1, 0.1, Infinity]) {
    expect(() => readWarnings([...rows, { ...last, tail: { ...last.tail, fragments } }])).toThrow(
      'spike redo: missing or invalid counter tail.fragments'
    );
  }
  const broken = structuredClone(last);
  Reflect.deleteProperty(broken.toc, 'indexVisits');
  expect(() => readWarnings([broken])).toThrow('toc.indexVisits');
  expect(() => readWarnings([{ ...last, totalPageReads: 0 }])).toThrow('inconsistent page counts');
  expect(() => readWarnings([{ ...last, step: 'edit' }])).toThrow('missing removal plan');
});

test('zero counters cannot conceal an index build or a page read', () => {
  const row = runPair(false).find((row) => row.variant === 'current' && row.step === 'undo')!;
  const warn = (change: Partial<typeof row>) => () => readWarnings([{ ...row, ...change }]);
  expect(warn({ toc: { ...row.toc, plans: 0 } })).toThrow('missing removal plan');
  expect(warn({ toc: { ...row.toc, indexBuilds: 2, indexVisits: 0 } })).toThrow('toc.indexVisits');
  expect(warn({ front: { ...row.front, fragments: 0 } })).toThrow('front.fragments');
  expect(warn({ repeat: { ...row.repeat, fragments: 1 } })).toThrow('repeat.fragments');
  expect(
    warn({
      chain: { pageReads: 0, fragments: 0 },
      totalPageReads: row.totalPageReads - row.chain.pageReads,
    })
  ).toThrow('inconsistent page counts');
});

test('checking line ownership reads no line lists on ordinary or restored pages', () => {
  for (const row of runPair(false)) {
    const { ownership } = row;
    expect(ownership.fragments).toBeGreaterThan(0);
    expect(ownership.lineReads).toBe(0);
    const repeated = { ...row, ownership: { ...ownership, lineReads: 1 } };
    expect(readWarnings([repeated])).toContainEqual({
      severity: 'regression',
      variant: row.variant,
      read: 'layout.pageParagraphs',
      counter: 'ownership.lineReads',
      limit: 0,
      max: 1,
      steps: [row.step],
      occurrences: 1,
    });
    expect(() => readWarnings([{ ...row, ownership: { ...ownership, fragments: 0 } }])).toThrow(
      'no paragraph owners checked'
    );
  }
});

test('a repeated page cannot hide behind an untouched page or a fast clock', () => {
  const row = runPair(false).find((row) => row.variant === 'spike' && row.step === 'cold')!;
  const repeated = { ...row, maxReadsPerPage: 2 };
  expect(readWarnings([repeated, { ...repeated, step: 'edit', maxReadsPerPage: 3 }])).toEqual([
    {
      severity: 'regression',
      variant: 'spike',
      read: 'layout.breaks',
      counter: 'maxReadsPerPage',
      max: 3,
      limit: 1,
      steps: ['cold', 'edit'],
      occurrences: 2,
    },
  ]);
  const baseline = { ...repeated, variant: 'current' as const };
  expect(readWarnings([baseline, { ...baseline, maxReadsPerPage: 3 }])).toMatchObject([
    { severity: 'regression', counter: 'maxReadsPerPage', limit: 1, max: 3, occurrences: 2 },
  ]);
  for (const key of ['front', 'chain', 'repeat'] as const) {
    const work = { pageReads: row[key].pageReads + 1, fragments: row[key].fragments + 1, ms: 0 };
    const delayed = {
      ...row,
      [key]: work,
      tail: { pageReads: row.tail.pageReads - 1, fragments: row.tail.fragments - 1 },
    };
    expect(readWarnings([delayed])).toMatchObject([
      { severity: 'regression', counter: key + '.pageReads', limit: row[key].pageReads },
    ]);
  }
  expect(readWarnings([{ ...repeated, retentionFallbacks: 1 }]).map((w) => w.counter)).toEqual([
    'retentionFallbacks',
  ]);
});

test('plans and index builds have independent limits at each step', () => {
  const rows = runPair(false);
  for (const row of rows) {
    const restored = row.step === 'undo' || row.step === 'redo';
    const plans = restored && row.variant === 'spike' ? 0 : 1;
    const toc = {
      ...row.toc,
      plans: plans + 1,
      indexBuilds: 1,
      indexVisits: 1,
    };
    const failures = readWarnings([{ ...row, toc }]).filter((w) => w.severity === 'regression');
    expect(failures).toMatchObject([
      { read: 'editor.toc', counter: 'toc.plans', limit: plans },
      { read: 'store.node', counter: 'toc.indexBuilds', limit: 0 },
      { read: 'store.node', counter: 'toc.indexVisits', limit: 0 },
    ]);
  }
});

test('profiling samples only the read boundaries and leaves outputs aggregate', () => {
  let ticks = 0;
  const trial = runPair(false, () => ticks++, true);
  expect(ticks).toBe(2 * 5 * trial.length);
  for (const row of trial) {
    for (const result of [row.toc, row.front, row.chain, row.repeat, row.tail])
      expect(result.ms).toBe(1);
    expect(row).not.toHaveProperty('answers');
  }
  expect(JSON.stringify(trial)).not.toContain('document.xml');
});

test('the CLI separates catalog paths from aggregate measurements', () => {
  const run = (...args: string[]) =>
    Bun.spawnSync({
      cmd: [process.execPath, resolve(import.meta.dir, 'read-bench.ts'), '--json', ...args],
      cwd: resolve(import.meta.dir, '../..'),
    });
  expect(JSON.parse(run('--list').stdout.toString())).toEqual(reads);
  const result = run('--runs', '2');
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  const json = result.stdout.toString();
  const trials = [runPair(false), runPair(false, undefined, true)];
  expect(JSON.parse(json)).toEqual({
    schema: 1,
    large: false,
    trials,
    warnings: readWarnings(trials.flat()),
  });
  expect(json).not.toMatch(/document\.xml|paragraphId|answers|\.ts#|packages\/|Heading|Body/);
  for (const args of [['--list', '--profile'], ['--runs', '0'], ['--runs', '26'], ['input.docx']]) {
    const invalid = run(...args);
    expect(invalid.exitCode).not.toBe(0);
    expect(invalid.stdout.length).toBe(0);
  }
});

test('a change of part, order, mode or session requires a fresh decision', () => {
  const part = fixture(2, 4);
  const order = documentOrder(layoutOf(part));
  const read = createCoverageRead();
  const ids = read(part, order);
  expect(ids).toHaveLength(2);
  expect(Object.isFrozen(ids)).toBe(true);
  expect(read(part, order)).toBe(ids);
  expect(createCoverageRead()(part, order)).not.toBe(ids);
  expect(read(fixture(0, 4), order)).toEqual([]);
  const changed = withFieldResultsMode('editable', () => read(part, order));
  expect(changed).not.toBe(ids);
  expect(changed).toEqual(withFieldResultsMode('editable', () => fullCoverageIds(part, order)));
  expect(read(part, order)).not.toBe(changed);
  const otherOrder = order.slice(0, 1);
  const empty = read(part, otherOrder);
  expect(empty).toEqual([]);
  expect(read(part, otherOrder)).toBe(empty);
  expect(read(part, order)).toEqual(ids);
});

test('history and oversized answers have bounded retention', () => {
  const read = createCoverageRead();
  const a = fixture(0, 1),
    b = fixture(0, 2),
    c = fixture(0, 3);
  const order = documentOrder(layoutOf(a));
  const first = read(a, order);
  const evicted = read(b, order);
  expect(read(a, order)).toBe(first);
  read(c, order);
  expect(read(b, order)).not.toBe(evicted);
  const large = createCoverageRead(() => Array<string>(MAX_RETAINED_TOC_IDS + 1).fill('id'));
  expect(large(a, order)).not.toBe(large(a, order));
});

test('covered TOC node answers expire after four other source parts', () => {
  const sources = Array.from({ length: 5 }, () => {
    const part = fixture(6, 32);
    const order = documentOrder(layoutOf(part));
    return () => fullCoverageIds(part, order);
  });
  const first = sources[0]!;
  const expected = first();
  expect(expected).toHaveLength(6);
  const counter = nodeIndexTestRecorder();
  for (const read of sources.slice(1, 4)) expect(read()).toEqual(expected);
  let visits = counter.completeVisits;
  expect(first()).toEqual(expected);
  expect(counter.completeVisits).toBe(visits);
  // Refresh all the other parts, including the fifth. They have the same
  // ids, but different immutable trees. An evicted answer is a normal miss.
  for (const read of sources.slice(1)) expect(read()).toEqual(expected);
  visits = counter.completeVisits;
  expect(first()).toEqual(expected);
  expect(counter.completeVisits).toBeGreaterThan(visits);
});

test('exceeding the node limit still resolves every covered TOC in document order', () => {
  // Each control needs its own lookup and four post-removal paragraph reads.
  const part = fixture(110, 2);
  const order = documentOrder(layoutOf(part));
  const body = part.root.children.find((child) => child.kind === 'body');
  if (body?.kind !== 'body') throw new Error('Missing fixture body');
  const expected = body.children.slice(3, 113).map((child) => child.id);
  expect(fullCoverageIds(part, order)).toEqual(expected);
  const counter = nodeIndexTestRecorder();
  const visits = counter.completeVisits;
  expect(fullCoverageIds(part, order)).toEqual(expected);
  expect(counter.completeVisits).toBeGreaterThan(visits);
});
