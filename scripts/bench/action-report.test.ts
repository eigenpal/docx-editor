import { test, expect } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateArgs } from './action-coverage.ts';
import { actionAttribution } from './action-attribution.ts';
import { checkAttribution, expectedRows, pageRow, workReport, workRows } from './action-report.ts';
import { jumpActions, jumpSizes, jumpTitle } from './action-shapes.ts';
import { readWork, renderWork, workChanges } from './action-report-comment.mjs';

const row = workRows('forward range', 8, 1, [])[0]!;
const report = { schema: 1, fixture: 'generated', runtime: 'test', rows: [{ ...row, peak: 2 }] };
test('Find reports the same budget as the generated edit case', () => {
  for (const [label, visits] of [
    ['cold Find', 1024],
    ['warm Find', 0],
    ['Find after insertText', 1],
    ['Find after undo', 0],
    ['Find after redo', 0],
  ] as const) {
    const rows = workRows(label, 1024, 1, []);
    expect(rows.find((row) => row.counter === 'visits')?.limit).toBe(visits);
    expect(rows.find((row) => row.counter === 'builds')?.limit).toBe(Number(visits > 0));
  }
});

test('header jump rows keep the query, first jump, repeat, and edit apart', () => {
  const group = {
    read: 'store.node',
    owner: 'store/package/ooxml-edit.ts#findNode',
    calls: 1,
    builds: 1,
    visits: 33,
    copied: 0,
    callers: { 'packages/core/src/editor/text-target.ts:1': 1 },
    phases: ['input'],
  } as Parameters<typeof workRows>[3][number];
  const rows = jumpActions.flatMap((label) =>
    workRows(label, 8, 1, label === 'first header jump' ? [group] : [])
  );
  expect(rows.map((r) => [r.action, r.counter, r.peak, r.limit])).toEqual([
    ['header Find', 'builds', 0, 0],
    ['header Find', 'visits', 0, 0],
    ['first header jump', 'builds', 1, 1],
    ['first header jump', 'visits', 33, 9],
    ['repeated header jump', 'builds', 0, 0],
    ['repeated header jump', 'visits', 0, 0],
    ['edit after header jump', 'builds', 0, 0],
    ['edit after header jump', 'visits', 0, 0],
  ]);
  // A report from before this case has no row, which is not a measured zero.
  const head = { ...report, rows };
  expect(workChanges(head, { ...report, rows: [row] })).toMatchObject({
    changes: [],
    unavailable: rows.length,
  });
  const jump = rows[3]!;
  const base = { ...report, rows: [jump] };
  const grown = { ...report, rows: [{ ...jump, peak: 34 }] };
  expect(workChanges(grown, base).changes).toHaveLength(1);
  expect(workChanges(base, grown).changes).toEqual([]);
});

test('a missing, renamed, or changed header jump row names its case and command', () => {
  const complete = expectedRows();
  expect(() => workReport(complete)).not.toThrow();
  const error = (rows: typeof complete) => {
    try {
      workReport(rows);
    } catch (thrown) {
      return (thrown as Error).message;
    }
    throw new Error('The report accepted the rows');
  };
  for (const [size, runs] of jumpSizes)
    for (const action of jumpActions)
      for (const counter of ['builds', 'visits']) {
        const at = complete.findIndex(
          (r) => r.action === action && r.size === size && r.runs === runs && r.counter === counter
        );
        const key = (name: string) =>
          JSON.stringify([name, size, runs, 'input', 'store.node', counter]);
        const command = `\nRun bun run check:reads -t '${jumpTitle(size, runs)}'\nRun bun run bench:actions --work`;
        expect(at).toBeGreaterThanOrEqual(0);
        expect(error(complete.filter((_, i) => i !== at))).toBe(
          'Missing measurements: ' + key(action) + command
        );
        const changed = (fields: Partial<typeof row>) =>
          complete.map((r, i) => (i === at ? ({ ...r, ...fields } as typeof r) : r));
        expect(error(changed({ action: 'renamed jump' }))).toBe(
          'Unexpected measurement: ' + key('renamed jump') + '\nRun bun run bench:actions --work'
        );
        expect(error(changed({ limit: complete[at]!.limit + 1 }))).toBe(
          'Invalid action measurement: ' + key(action) + command
        );
      }
});

test('existing and improved work stays quiet, new and increased warnings identify the caller', () => {
  const before = { ...row, peak: 1 };
  const base = { ...report, rows: [before] };
  expect(workChanges(report, report).changes).toEqual([]);
  expect(workChanges(base, report).changes).toEqual([]);
  expect(workChanges(report, base).changes).toHaveLength(1);
  const added = {
    ...report,
    rows: [{ ...row, peak: 3, callers: ['packages/core/src/editor/panel.ts:2'] }],
  };
  const text = renderWork(added, report).join('\n');
  for (const detail of [
    'forward range',
    '1 run per plain paragraph',
    'input',
    row.owner,
    'Caller `packages/core/src/editor/panel.ts:2`',
    'builds',
    '2 → 3',
    'target 1',
    'bun run bench:actions --work',
  ])
    expect(text).toContain(detail);
});

test('the comparison distinguishes text runs from samples and lists each peak caller', () => {
  const callers = ['packages/core/src/editor/a.ts:1', 'packages/core/src/editor/b.ts:2'];
  const sample = { ...row, runs: 32, callers };
  const base = { ...report, rows: [{ ...sample, peak: 1 }] };
  const head = { ...report, rows: [{ ...sample, peak: 2 }] };
  const text = renderWork(head, base).join('\n');
  expect(text).toContain('32 runs per plain paragraph');
  expect(text).toContain(
    'Callers `packages/core/src/editor/a.ts:1`, `packages/core/src/editor/b.ts:2`'
  );
});

test('missing case, changed fixture, runtime and absent baseline never become a zero', () => {
  for (const base of [
    undefined,
    { ...report, fixture: 'other' },
    { ...report, runtime: 'other' },
    { ...report, rows: [{ ...row, size: 1024 }] },
  ]) {
    expect(workChanges(report, base)).toEqual({ changes: [], unavailable: 1 });
    expect(renderWork(report, base).join('\n')).toContain('Baseline unavailable');
  }
  expect(() => workReport([row])).toThrow('Missing measurements');
  expect(() => workReport([row, row])).toThrow('Unexpected measurement');
});

test('page visits compare the same action and exclude incidental data', () => {
  const site = 'packages/core/src/editor/selected-drawing-record.ts:78';
  const page = pageRow('programmatic caret', 1024, 127, [site, 'private input'])!;
  expect(page.callers).toEqual([site]);
  expect(page.limit).toBe(0);
  expect(page.owner).toContain('createSelectionRangeRead');
  expect(pageRow('private input', 1024, 127, [site])).toBeUndefined();
  const head = { ...report, rows: [page] };
  const base = { ...report, rows: [{ ...page, peak: 0 }] };
  expect(workChanges(head, base).changes).toHaveLength(1);
  expect(workChanges(head, report).unavailable).toBe(1);
  expect(workChanges(base, head).changes).toHaveLength(0);
});

test('the report includes approved actions, counters and relative caller paths only', () => {
  const trace = actionAttribution();
  trace.record('binding.stories', [{ content: 'private' }, 'private'], {
    built: true,
    source: '/private/packages/core/src/editor/panel.ts:3',
  });
  const groups = trace.finish();
  expect(workRows('private', 8, 1, groups)).toEqual([]);
  const rows = workRows('forward range', 8, 1, groups);
  expect(JSON.stringify(rows)).not.toContain('private');
  expect(rows[0]?.callers).toEqual(['packages/core/src/editor/panel.ts:3']);
  const dir = mkdtempSync(join(tmpdir(), 'action-report-'));
  try {
    const path = join(dir, 'work.json');
    writeFileSync(path, JSON.stringify({ ...report, rows }));
    expect(readWork(path).rows).toEqual(rows);
    for (const bad of [
      { peak: -1 },
      { limit: 0.1 },
      { peak: null },
      { callers: ['/private/file.ts'] },
      { action: '<injection>' },
      { action: '/private/file' },
      { owner: '../private/file' },
      { read: 'read /private/file' },
    ]) {
      writeFileSync(path, JSON.stringify({ ...report, rows: [{ ...row, ...bad }] }));
      expect(() => readWork(path)).toThrow('Invalid');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('generated documents stay separate when the result and paragraph count agree', () => {
  const header = workRows('cold Find stories', 16, 1, []);
  const rows = workRows('cold Find rows', 16, 1, []);
  expect(header).toHaveLength(4);
  expect(header.map((row) => [row.read, row.counter, row.limit])).toEqual([
    ['binding.search', 'builds', 1],
    ['binding.search', 'visits', 16],
    ['store.node', 'builds', 0],
    ['store.node', 'visits', 0],
  ]);
  expect(workRows('warm Find stories', 16, 1, []).every((row) => row.limit === 0)).toBe(true);
  expect(workChanges({ ...report, rows: header }, { ...report, rows })).toEqual({
    changes: [],
    unavailable: 4,
  });
  expect(workRows('cold Find private input', 16, 1, [])).toEqual([]);
});

test('work mode cannot suppress requested coverage', () => {
  validateArgs(['--work']);
  expect(() => validateArgs(['--coverage', '--work'])).toThrow();
  expect(() => validateArgs(['--work', '--browser'])).toThrow();
});

test('the caller limit cannot hide the group responsible for peak work', () => {
  const trace = actionAttribution();
  for (let i = 0; i < 4; i++)
    trace.record('binding.stories', [i], {
      built: false,
      source: 'packages/core/src/editor/hit.ts:' + (i + 1),
    });
  const source = 'packages/core/src/editor/expensive.ts:5';
  for (let i = 0; i < 2; i++) trace.record('binding.stories', [4], { built: true, source });
  expect(workRows('forward range', 8, 1, trace.finish())[0]).toMatchObject({
    peak: 2,
    callers: [source],
  });
});

test('reject incomplete measurements and fields outside the report format', () => {
  const dir = mkdtempSync(join(tmpdir(), 'action-report-'));
  const path = join(dir, 'work.json');
  try {
    for (const change of [
      { peak: undefined },
      { limit: undefined },
      { peak: null },
      { peak: -1 },
      { limit: 0.5 },
      { peak: Number.MAX_SAFE_INTEGER + 1 },
      { queryText: 'example' },
      { callers: [['packages/core/src/editor/panel.ts:2']] },
      { callers: ['packages/core/src/../panel.ts:2'] },
      { callers: ['packages/core/src/editor/panel.ts:0'] },
      { callers: ['/private/unrelated.ts:1'] },
    ]) {
      const bad = { ...row, ...change };
      expect(() => workReport([bad as typeof row])).toThrow('Invalid action measurement');
      writeFileSync(path, JSON.stringify({ ...report, rows: [bad] }));
      expect(() => readWork(path)).toThrow('Invalid');
    }
    for (const bad of [
      { queryText: 'example' },
      { runtime: 'test\nfile' },
      { fixture: 2 },
      { rows: [null] },
    ]) {
      writeFileSync(path, JSON.stringify({ ...report, ...bad }));
      expect(() => readWork(path)).toThrow(/action (work report|measurement)/);
    }
    for (const change of [{ owner: 'unknown' }, { limit: row.limit + 1 }])
      expect(() => workReport([{ ...row, ...change } as typeof row])).toThrow(
        'Invalid action measurement'
      );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('missing baseline cases identify the measurement and give a reproduction command', () => {
  const base = { ...report, rows: [row, { ...row, action: 'other', size: 1024, runs: 32 }] };
  const text = renderWork({ ...report, rows: [row] }, base).join('\n');
  expect(text).toContain('1 baseline measurement missing from this run');
  for (const detail of [
    'other',
    '1024',
    '32 runs',
    row.read + '.' + row.counter,
    'bun run bench:actions --work',
  ])
    expect(text).toContain(detail);
  expect(text).not.toContain('No new or increased warnings');
  expect(renderWork(report, { ...base, runtime: 'different' }).join('\n')).not.toContain(
    'missing from this run'
  );
});

test('reader groups must cover the observed calls and visits', () => {
  const none = {
    lists: 0,
    listBuilds: 0,
    storyBuilds: 0,
    searchBuilds: 0,
    storyParts: 0,
    orderBuilds: 0,
    paragraphIds: 0,
    paragraphIdsIn: 0,
    searchCalls: 0,
    searchVisits: 0,
    storyWalks: 0,
    walkedParagraphs: 0,
    indexBuilds: 0,
    indexVisits: 0,
  };
  expect(() => checkAttribution('selection', [], none)).not.toThrow();
  for (const [name, metric] of [
    ['lists', 'editor.bookmarks.calls'],
    ['listBuilds', 'editor.bookmarks.builds'],
    ['storyBuilds', 'binding.stories.builds'],
    ['searchBuilds', 'binding.search.builds'],
    ['storyParts', 'binding.stories.calls'],
    ['orderBuilds', 'editor.order.builds'],
    ['paragraphIdsIn', 'editor.order.copied'],
    ['searchCalls', 'binding.search.calls'],
    ['searchVisits', 'binding.search.visits'],
    ['storyWalks', 'store.paragraphs.calls'],
    ['walkedParagraphs', 'store.paragraphs.visits'],
  ])
    expect(() => checkAttribution('selection', [], { ...none, [name!]: 1 })).toThrow(metric);
  for (const [name, metric] of [
    ['indexBuilds', 'store.node.builds'],
    ['indexVisits', 'store.node.visits'],
  ])
    for (const action of jumpActions)
      expect(() => checkAttribution(action, [], { ...none, [name!]: 1 })).toThrow(metric);
  const trace = actionAttribution();
  trace.record('editor.bookmarks', [], { built: false });
  const groups = trace.finish();
  expect(() => checkAttribution('selection', groups, { ...none, lists: 1 })).not.toThrow();
  expect(() => checkAttribution('selection', groups, { ...none, lists: 2 })).toThrow(
    'recorded 1 of 2'
  );
});
