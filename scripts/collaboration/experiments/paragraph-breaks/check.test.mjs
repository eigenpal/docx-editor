import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { groupDifferences, printReport, runReport } from './check.mjs';
import { editorTrials, readEvidence } from './baseline.ts';

const cli = resolve(import.meta.dir, 'check.mjs');
function run(status, ...args) {
  const result = Bun.spawnSync([process.execPath, cli, ...args, '--json']);
  const report = JSON.parse(result.stdout.toString());
  expect(result.exitCode, result.stderr.toString()).toBe(status);
  expect(report.ok).toBe(status === 0);
  return report;
}

test('listing a changed command selects every schedule without reporting results', () => {
  const path = 'packages/core/src/editor/cell-rectangle-clear.ts';
  const report = run(0, '--list', '--path', path);
  expect(report.mode).toBe('list');
  expect(report.selection.reasons).toEqual([{ path, role: 'command' }]);
  expect(report.selection.rule.commands).toContain(
    'bun test ./scripts/collaboration/experiments/paragraph-breaks/check.test.mjs'
  );
  expect(report.schedules.map((s) => s.id)).toEqual([...editorTrials()].map((trial) => trial.id));
  expect(report.observations).toBeUndefined();
}, 60_000);

test('a planned file keeps its owner across path spellings', () => {
  const path = 'packages/core/src/editor/cell-rectangle-clear.ts';
  const absolute = resolve(import.meta.dir, '../../../..', path);
  for (const spelling of [absolute, './packages/core/../core/src/editor/cell-rectangle-clear.ts']) {
    const report = run(0, '--list', '--path', spelling);
    expect(report.selection.reasons).toEqual([{ path, role: 'command' }]);
    expect(report.selection.missing).toEqual([]);
  }
  for (const invalid of [
    '../outside.ts',
    resolve(absolute, '../../../../../../outside.ts'),
    'packages/core',
  ])
    expect(run(1, '--list', '--path', invalid).mode).toBe('error');
  expect(run(0, '--path', 'absent-file.ts').selection.missing).toEqual(['absent-file.ts']);
}, 90_000);

test('a planned requirement has a distinct diagnostic', () => {
  const report = run(1, '--replay', 'PB-13');
  expect(report.error).toContain('has no editor schedule (planned)');
  expect(run(1, '--replay', 'PB-04').error).toContain(
    'Run bun test ./scripts/collaboration/experiments/paragraph-breaks/equal-text.test.ts'
  );
  expect(run(1, '--replay', 'CC-05').error).toContain('links to empty source');
  expect(run(1, '--replay', 'CC-03').error).toContain('Run bun test ./');
}, 60_000);

test('unrelated paths skip the editor and missing owners select all schedules with a gap', () => {
  expect(run(0, '--path', 'README.md').mode).toBe('skipped');
  const path = 'packages/pro/src/collaboration/document/paragraph-text-unassigned.ts';
  const report = run(1, '--list', '--path', path);
  expect(report.mode).toBe('list');
  expect(report.selection.gaps).toEqual([path]);
  expect(report.schedules.map((s) => s.id)).toEqual([...editorTrials()].map((trial) => trial.id));
  expect(report.observations).toBeUndefined();
}, 60_000);

test('a completed run reports every observation and fails on a gap or an unexpected status', () => {
  const good = {
    mode: 'baseline',
    observations: [{ status: 'matched' }, { status: 'known' }],
    problems: [],
  };
  const clean = { gaps: [] };
  const gap = runReport({ gaps: ['unowned.ts'] }, good);
  expect(gap.ok).toBe(false);
  expect(gap.observations).toEqual(good.observations);
  const existing = { gaps: ['removed.ts', 'existing.ts'], newGaps: [] };
  const partial = runReport(existing, good);
  expect(partial).toMatchObject({ ok: true, coverage: 'partial', selection: existing });
  expect(runReport({ gaps: ['new.ts'], newGaps: ['new.ts'] }, good).ok).toBe(false);
  expect(runReport(existing, { ...good, problems: [{}] }).ok).toBe(false);
  expect(runReport(existing, { ...good, observations: [{ status: 'incomplete' }] }).ok).toBe(false);
  expect(runReport(clean, good).ok).toBe(true);
  expect(runReport(clean, { ...good, mode: 'strict' }).ok).toBe(false);
  expect(runReport(clean, { ...good, observations: [] }).ok).toBe(false);
  for (const status of ['new', 'changed', 'changed expectation', 'stale', 'incomplete'])
    expect(runReport(clean, { ...good, observations: [...good.observations, { status }] }).ok).toBe(
      false
    );
});

test('a selector cannot silently replace another or run a different group', () => {
  for (const args of [
    ['--replay', 'unknown'],
    ['--rule', 'unknown'],
    ['--list', '--replay', 'PB-01'],
    ['--path', 'README.md', '--changed', 'HEAD'],
    ['--replay', 'PB-01', '--replay', 'PB-02'],
    ['--path', ''],
  ])
    expect(run(1, ...args).mode).toBe('error');
}, 90_000);

test('a requirement replay fails on known differences and reports the exact reader', () => {
  const ids = [...editorTrials()]
    .filter((t) => t.schedule.requirement === 'PB-01')
    .map((t) => t.id);
  const reviewed = readEvidence().filter((row) => ids.includes(row.id) && row.failure);
  const report = run(reviewed.length ? 1 : 0, '--replay', 'PB-01', '--triage');
  expect(report.mode).toBe('strict');
  expect(report.observations.map((row) => row.id)).toEqual(ids);
  for (const row of report.observations) {
    expect(row.reads).toBeGreaterThan(0);
    expect(row.verified).toHaveLength(row.reads);
  }
  const differences = report.observations.filter((row) => row.status !== 'matched');
  expect(differences.map((row) => row.id)).toEqual(reviewed.map((row) => row.id));
  for (const row of differences) {
    expect(row.status).toBe('known');
    const group = report.groups.find((item) => item.ids.includes(row.id));
    expect(group).toMatchObject({
      requirement: 'PB-01',
      checkpoint: row.first.checkpoint,
      reader: row.first.reader,
      view: row.first.view,
    });
    expect(group.replay).toContain(group.ids[0]);
  }
}, 120_000);

test('an exact replay checks only that schedule through the last reopened DOCX', () => {
  const id = 'offline/observed deletion, A=1, B=2';
  const report = run(0, '--replay', id);
  expect(report.counts).toEqual({ matched: 1 });
  expect(report.observations.map((row) => row.id)).toEqual([id]);
  expect(report.observations[0]).not.toHaveProperty('trace');
  expect(report.observations[0].verified.at(-1)).toMatchObject({
    checkpoint: 'redone',
    reader: 'fresh',
    view: 'DOCX',
  });
}, 60_000);

test('trace shows each reader at delivery and both sides of an undo without accepting a known failure', () => {
  const id = 'populated/populated/received, A=2, B=1';
  const record = readEvidence().find((r) => r.id === id);
  const report = run(record.failure ? 1 : 0, '--replay', id, '--trace');
  expect(report.mode).toBe('strict');
  const [row] = report.observations;
  expect(row.trace.map(({ expected, actual, ...where }) => where)).toEqual(row.verified);
  expect(row.trace).toHaveLength(22);
  expect(row.trace[0]).toEqual({
    checkpoint: 'received',
    reader: 'Bob',
    view: 'live',
    expected: { paragraphs: ['A0', 'X', 'D'] },
    actual: { paragraphs: ['A0', 'X', 'D'] },
  });
  for (const sample of row.trace) {
    if (sample.checkpoint === 'received') continue;
    const wanted = sample.checkpoint === 'undone' ? ['A09', 'X!', 'D'] : ['A09X!', 'D'];
    expect(sample.expected).toEqual({ paragraphs: wanted });
    if (row.first?.checkpoint === sample.checkpoint) {
      expect(sample.actual.paragraphs).toEqual(row.first.actual);
      expect(sample.actual).not.toEqual(sample.expected);
    }
  }
  if (record.failure) expect(row.first).toBeDefined();
}, 90_000);

test('trace distinguishes changed bold from a text difference in a three-author history', () => {
  const id = 'history/original Carol format, A=1, B=2, C=3';
  const record = readEvidence().find((r) => r.id === id);
  const {
    observations: [row],
  } = run(record.failure ? 1 : 0, '--trace', '--replay', id, '--triage');
  const undo = row.trace.filter((sample) => sample.checkpoint === 'join undo');
  expect(undo.map((sample) => sample.reader)).toEqual(
    ['Alice', 'Bob', 'Carol', 'fresh'].flatMap((name) => [name, name])
  );
  for (const entry of undo) {
    expect(entry.expected).toEqual({ paragraphs: ['A', 'XY'], bold: 'X' });
    expect(entry.actual.paragraphs).toEqual(entry.expected.paragraphs);
    expect(entry.actual.bold).toBe(row.first?.format?.actual ?? 'X');
  }
}, 90_000);

test('text output flags the first unverified view and offers a trace command', () => {
  const common = { checkpoint: 'undone', reader: 'Bob' };
  const live = { ...common, view: 'live' };
  const nextRead = { ...common, view: 'DOCX' };
  const expected = { paragraphs: ['A', ''] };
  const row = {
    id: 'sample',
    status: 'incomplete',
    nextRead,
    verified: [live],
    trace: [
      { ...live, expected, actual: expected },
      { ...nextRead, expected, actual: { paragraphs: ['A'] } },
    ],
  };
  const report = runReport(
    { gaps: [], unmapped: [] },
    { mode: 'strict', observations: [row] },
    true
  );
  const lines = [];
  printReport(report, (line) => lines.push(line));
  expect(lines.some((line) => line.includes('--trace'))).toBe(false);
  const hints = [];
  const plain = { ...row, trace: undefined };
  printReport({ ...report, observations: [plain] }, (line) => hints.push(line));
  expect(hints.some((line) => line.includes('--trace'))).toBe(true);
  const samples = lines.slice(lines.indexOf('Trace for sample') + 1);
  expect(samples).toHaveLength(2);
  expect(samples[0]).toStartWith('undone / Bob / live  ');
  expect(samples[1]).toStartWith('unverified · undone / Bob / DOCX  ');
});

test('trace requires one exact schedule ID', () => {
  for (const args of [[], ['--replay', 'PB-01'], ['--path', 'README.md']]) {
    const report = run(1, '--trace', ...args);
    expect(report.mode).toBe('error');
    expect(report.error).toContain('exact');
    expect(report.observations).toBeUndefined();
  }
}, 60_000);

test('grouping separates incomplete reads, changed failures, and reviewed failures', () => {
  const first = { checkpoint: 'joined', reader: 'Alice', view: 'DOCX', kind: 'loss' };
  const row = { requirement: 'PB-01', first, status: 'known' };
  const changed = { requirement: 'PB-01', status: 'changed expectation' };
  expect(
    groupDifferences([
      { ...changed, id: 'early', checkpoint: 'joined' },
      { ...changed, id: 'late', checkpoint: 'undone' },
    ]).map((group) => group.checkpoint)
  ).toEqual(['joined', 'undone']);
  const groups = groupDifferences([
    { ...row, id: 'left' },
    { ...row, id: 'right' },
    { ...row, id: 'changed', status: 'changed' },
    { ...row, id: 'fresh', first: { ...first, reader: 'fresh' } },
    { ...row, id: 'matched', status: 'matched' },
    {
      ...row,
      id: 'missing',
      status: 'incomplete',
      first: undefined,
      nextRead: first,
      error: 'missing read',
    },
  ]);
  expect(groups.map((g) => g.ids)).toEqual([
    ['changed'],
    ['missing'],
    ['left', 'right'],
    ['fresh'],
  ]);
  expect(groups[1]).toMatchObject({
    status: 'incomplete',
    reader: 'Alice',
    view: 'DOCX',
    error: 'missing read',
  });
});
