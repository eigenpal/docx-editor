import { bookmarkShortcut, checkDialogReads } from './action-bookmark-dialog.ts';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test, expect } from 'bun:test';
import { workRows } from './action-report.ts';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  captureProblems,
  checkedProblem,
  compareWork,
  failedTriage,
  problemsIn,
  sourceLocations,
  triageReport,
} from './action-triage.ts';

const row = workRows('forward range', 8, 1, [])[0]!;
const complete = {
  work: { schema: 1, fixture: 'generated', runtime: 'test', rows: [row] },
  routes: { verified: ['query:bookmarks'], gaps: ['query:styles'] },
  consumers: { total: 1, unverified: [], files: { inspected: 1, withChangedConsumers: 1 } },
};
const duplicate = {
  kind: 'duplicate' as const,
  action: row.action,
  read: row.read,
  owner: row.owner,
  counter: 'builds',
  observed: 2,
  limit: 1,
  size: 8,
  unit: 'paragraphs' as const,
  callers: ['packages/core/src/editor/panel.ts:2'],
};

test('triage distinguishes existing gaps from unverified changes and requires browser evidence separately', () => {
  const report = triageReport('abcdef', true, [], [], complete);
  expect(report.status).toBe('passed');
  expect(report.routes).toEqual({ verified: 1, unverified: 1 });
  expect(report.browser.measured).toBe(false);
  expect(report.browser.opening).toBe('bun run bench:lifecycle:browser');
  expect(report.browser.interaction).toBe('bun run bench:edit:browser');
  expect(report.reproduce.routes).toContain('--base abcdef');
  const site = { kind: 'query:bookmarks', path: 'packages/react/src/Panel.tsx', line: 9 };
  const changed = { ...complete, consumers: { ...complete.consumers, unverified: [site] } };
  expect(triageReport('abcdef', false, [], [], changed).status).toBe('review');
  expect(triageReport('abcdef', true, [], [], changed).status).toBe('failed');
});

test('inspected files without a changed consumer add context and no finding', () => {
  const report = (inspected: number, strict: boolean) =>
    triageReport('a', strict, [], [], {
      ...complete,
      consumers: { total: 0, unverified: [], files: { inspected, withChangedConsumers: 0 } },
    });
  for (const strict of [false, true]) {
    const { changedConsumers, ...rest } = report(9, strict);
    expect(changedConsumers).toEqual({
      total: 0,
      unverified: [],
      files: { inspected: 9, withChangedConsumers: 0 },
    });
    const { changedConsumers: empty, ...unchanged } = report(0, strict);
    expect(empty?.files.inspected).toBe(0);
    expect(rest).toEqual(unchanged);
    expect(rest.status).toBe('passed');
  }
});

test('excess work and duplicate builds identify the measured owner without exposing a stack', () => {
  const excessive = { ...row, peak: row.limit + 1 };
  const report = { ...complete, work: { ...complete.work, rows: [excessive] } };
  expect(triageReport('a', false, [], [], report).status).toBe('review');
  expect(triageReport('a', true, [], [], report).work?.overBudget).toEqual([excessive]);
  expect(triageReport('a', false, [duplicate], [], complete).status).toBe('review');
  expect(triageReport('a', true, [duplicate], [], complete).status).toBe('failed');
  expect(
    sourceLocations([
      'at SECRET (/private/user/packages/core/src/editor/file.ts:24:11)',
      'at SECRET (/secret/packages/react/src/Control.tsx:2:5)',
      '/secret/unknown/path.ts:6',
      'packages/core/src/editor/file.ts:24',
    ])
  ).toEqual(['packages/core/src/editor/file.ts:24', 'packages/react/src/Control.tsx:2']);
});

test('incomplete checks never become zero work and cannot pass in either mode', () => {
  for (const strict of [false, true]) {
    const report = triageReport(
      'a',
      strict,
      [{ ...duplicate, kind: 'limit' }],
      ['Missing results']
    );
    expect(report.status).toBe('failed');
    expect(report.observations[0]!.owner).toBe(duplicate.owner);
    expect(report.work).toBeNull();
    expect(report.routes).toBeNull();
    expect(report.changedConsumers).toBeNull();
    expect(triageReport('a', strict, [], ['Missing result check'], complete).status).toBe('failed');
  }
});

test('read only bounded source locations and complete observations', () => {
  expect(
    sourceLocations([
      'C:\\private\\packages\\core\\src\\editor\\test.ts:24:9',
      'packages/core/src/../../private/user.ts:1',
      'packages/vue/src/file.ts:0',
    ])
  ).toEqual(['packages/core/src/editor/test.ts:24']);
  const root = mkdtempSync(join(tmpdir(), 'editor-observations-'));
  const directory = join(root, 'reads');
  try {
    mkdirSync(directory);
    const file = join(directory, 'problems');
    expect(problemsIn(root)).toEqual([]);
    writeFileSync(file, JSON.stringify(duplicate) + '\n');
    expect(problemsIn(root)).toEqual([duplicate]);
    for (const entry of [
      { ...duplicate, callers: ['/private/packages/core/src/file.ts:19'] },
      { ...duplicate, stack: 'private' },
      { ...duplicate, chains: [['/private/path.ts:42']] },
      { ...duplicate, phase: 'extra' },
      { ...duplicate, observed: undefined },
      { ...duplicate, kind: 'unknown' },
      { ...duplicate, observed: duplicate.limit },
    ]) {
      writeFileSync(file, JSON.stringify(entry) + '\n');
      expect(() => problemsIn(root)).toThrow('Invalid editor action observation');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const route = 'key:edit:Ctrl+Shift+F5:onRequestBookmark';
const limit = { ...duplicate, kind: 'limit' as const };

test('direct bookmark failures give distinct source lines and one test command', () => {
  const callers = new Set([
    '/private/path/packages/react/src/editor/useBookmarks.ts:67:9',
    'packages/react/src/editor/Panel.tsx:9',
    'packages/react/src/editor/useBookmarks.ts:67:9',
  ]);
  let message = '';
  try {
    checkDialogReads('react', 3, 1, callers, () => {});
  } catch (error) {
    message = String(error);
  }
  expect(message).toContain('packages/core/src/editor/surface-bookmarks.ts#createSurfaceBookmarks');
  expect(message).toContain(
    'Called from packages/react/src/editor/useBookmarks.ts:67, packages/react/src/editor/Panel.tsx:9'
  );
  expect(message).toContain(
    "bun test ./packages/react/test/bookmark-dialog.test.tsx -t 'bookmark read limits'"
  );
  expect(message).not.toContain('private');
});

test('excess bookmark requests report the adapter, state, and caller', () => {
  for (const adapter of ['react', 'vue'] as const) {
    for (const allowed of [0, 1] as const) {
      const caller = 'packages/' + adapter + '/src/editor/useBookmarks.ts:2';
      const rows: unknown[] = [];
      const emit = (row: Parameters<typeof checkedProblem>[0]) => {
        rows.push(checkedProblem(row));
      };
      checkDialogReads(adapter, allowed, allowed, new Set([caller]), emit);
      expect(rows).toHaveLength(0);
      expect(() =>
        checkDialogReads(adapter, allowed + 1, allowed, new Set([caller]), emit)
      ).toThrow('bun test ./packages/' + adapter + '/test/bookmark-dialog.test.');
      expect(rows).toEqual([
        expect.objectContaining({
          action: allowed ? bookmarkShortcut : 'selection with bookmark dialog closed',
          read: 'query:bookmarks',
          counter: adapter + (allowed ? ' open requests' : ' closed requests'),
          observed: allowed + 1,
          limit: allowed,
          callers: [caller],
        }),
      ]);
    }
  }
});

test('a recording error preserves the measured bookmark limit', () => {
  expect(() =>
    checkDialogReads('react', 2, 1, new Set(), () => {
      throw new Error('private data');
    })
  ).toThrow(/react bookmark requests with dialog open = 2 \(limit 1\).*\n.*\nCould not record/);
});

test('observations reject unregistered labels, coerced values, and injected data', () => {
  const rejected: unknown[] = [
    null,
    [limit],
    'limit',
    { ...limit, action: 'key:edit:Shift+ArrowLeft:navigate["<img src=x>",true]' },
    { ...limit, action: route + ' selection selection' },
    { ...limit, action: route + ' other' },
    { ...limit, action: [route] },
    { ...limit, action: 'query:notRegistered' },
    { ...limit, action: route + ' selected text extra' },
    { ...limit, action: 'unrequested list (probe)' },
    { ...limit, action: 'x'.repeat(121) },
    { ...limit, counter: ['page[1]'] },
    { ...limit, counter: 'page[-1]' },
    { ...limit, counter: 'page[01]' },
    { ...limit, counter: 'page[1](https://example.com)' },
    { ...limit, counter: 'page[1234567]' },
    { ...limit, action: 'query:bookmarks' },
    { ...limit, read: route },
    { ...limit, read: 'editor.notAKey' },
    { ...limit, read: 'query:../private' },
    { ...limit, read: 'query:noSuchProperty' },
    { ...limit, read: 'selector:use editor' },
    { ...limit, read: 'script:alert' },
    { ...limit, read: ['query:bookmarks'] },
    { ...limit, owner: '/private/user/packages/core/src/editor/file.ts' },
    { ...limit, owner: 'packages/core/../../private' },
    { ...limit, callers: 'packages/core/src/editor/panel.ts:2', chains: [[limit.callers[0]]] },
    { ...limit, callers: [['packages/core/src/editor/panel.ts:2']] },
    { ...limit, chains: [[['packages/core/src/editor/panel.ts:2']]] },
    { ...limit, chains: [] as string[][] },
    { ...limit, chains: [[]] },
    { ...limit, runs: null },
    { ...limit, runs: '1' },
    { ...limit, observed: [9] },
    { ...limit, size: -1 },
    { ...limit, unit: ['pages'] },
    { ...limit, kind: ['limit'] },
    { ...limit, ['__proto__']: { polluted: true } },
  ];
  for (const entry of rejected)
    expect(() => checkedProblem(entry as typeof limit), JSON.stringify(entry)).toThrow(
      'Invalid editor action observation'
    );
  expect(({} as Record<string, unknown>).polluted).toBeUndefined();
});

test('failing to record a duplicate keeps the original measured failure', () => {
  const recorder = captureProblems(() => {
    throw new Error('private stack');
  });
  const errors = ['editor.order.orderBuilds = 2 (limit 1)'];
  recorder.add(duplicate);
  recorder.finish(errors);
  expect(errors[0]).toBe('editor.order.orderBuilds = 2 (limit 1)');
  expect(errors[1]).toContain('Could not record');
  expect(errors.join(' ')).not.toContain('private');
});

test('measurement failures preserve caller and route evidence and report no work', () => {
  const partial = {
    routes: complete.routes,
    consumers: {
      total: 1,
      unverified: [{ kind: 'query:bookmarks', path: 'packages/react/src/Panel.tsx', line: 9 }],
      files: { inspected: 3, withChangedConsumers: 1 },
    },
  };
  const report = failedTriage(undefined, 'a', false, 'Missing measurements.', partial, [
    'Missing caller',
  ]);
  expect(report.status).toBe('failed');
  expect(report.routes?.verified).toBe(1);
  expect(report.changedConsumers).toEqual(partial.consumers);
  expect(report.work).toBeNull();
  expect(report.errors).toEqual(['Missing caller', 'Missing measurements. See stderr.']);
  expect(report.reasons).toContainEqual({ scope: 'changed', kind: 'unverifiedConsumer', count: 1 });
});

test('compare like work separately from the current findings and flag missing measurements', () => {
  const before = { ...complete.work, rows: [{ ...row, peak: 2 }] };
  const work = { ...before, rows: [{ ...row, peak: 3 }] };
  expect(compareWork(before, before)).toEqual({
    changes: [],
    targets: [],
    unavailable: [],
    removed: [],
  });
  const comparison = compareWork(work, before);
  const review = triageReport('a', true, [duplicate], [], { ...complete, work, comparison });
  expect(review.status).toBe('failed');
  expect(review.reasons).toContainEqual({ kind: 'duplicate', scope: 'measured', count: 1 });
  expect(review.reasons).toContainEqual({
    kind: 'newOrIncreasedWarning',
    scope: 'changed',
    count: 1,
  });
  expect(review.work?.comparison?.changes[0]).toEqual({ row: work.rows[0], previous: 2 });
  const tighter = { ...work, rows: [{ ...row, peak: 2, limit: 1 }] };
  const allowed = { ...before, rows: [{ ...row, peak: 2, limit: 2 }] };
  const lowered = compareWork(tighter, allowed);
  expect(lowered.changes).toEqual([{ row: tighter.rows[0], previous: 2 }]);
  const otherCase = { ...before, rows: [{ ...row, runs: 32 }] };
  const mismatch = compareWork(work, otherCase);
  const { action, size, phase, read, counter } = row;
  const id = { action, size, phase, read, counter };
  expect(mismatch).toEqual({
    changes: [],
    targets: [],
    unavailable: [{ ...id, runs: row.runs }],
    removed: [{ ...id, runs: 32 }],
  });
  expect(triageReport('a', false, [], [], { ...complete, work, comparison: mismatch }).status).toBe(
    'failed'
  );
  for (const key of ['runtime', 'fixture'])
    expect(() => compareWork(work, { ...before, [key]: 'other' })).toThrow(
      'same generated fixture'
    );
});

test('raising a target cannot hide a larger peak', () => {
  const before = { ...complete.work, rows: [{ ...row, peak: 2, limit: 1 }] };
  const work = { ...before, rows: [{ ...row, peak: 3, limit: 3 }] };
  const comparison = compareWork(work, before);
  const review = triageReport('a', true, [], [], { ...complete, work, comparison });
  expect(review.status).toBe('failed');
  expect(review.reasons).toEqual([{ kind: 'changedTarget', scope: 'changed', count: 1 }]);
  expect(review.work?.comparison?.targets).toEqual([
    { row: work.rows[0], previousLimit: 1, previousPeak: 2 },
  ]);
  expect(review.work?.overBudget).toEqual([]);
});

test('invalid triage arguments give one JSON failure with the usage and no argument values', () => {
  const run = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL('./action-coverage.ts', import.meta.url)),
      '--triage',
      '--base',
      '--private-flag',
    ],
    { encoding: 'utf8' }
  );
  expect(run.status).toBe(1);
  expect(JSON.parse(run.stdout)).toMatchObject({
    status: 'failed',
    work: null,
    routes: null,
    changedConsumers: null,
  });
  expect(run.stdout).toContain('Use --triage');
  expect(run.stdout).not.toContain('private-flag');
  expect(run.stderr).toContain('requires a revision');
});
