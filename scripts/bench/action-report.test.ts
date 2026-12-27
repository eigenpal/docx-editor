import { test, expect } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateArgs } from './action-coverage.ts';
import { actionAttribution } from './action-attribution.ts';
import { checkAttribution, expectedRows, pageRow, workReport, workRows } from './action-report.ts';
import { jumpActions, jumpSizes, jumpTitle } from './action-shapes.ts';
import { readWork, renderWork, workChanges, type BaseSource } from './action-report-comment.mjs';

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

type Case = [basePeak: number, baseTarget: number, headPeak: number, headTarget: number];
const quiet = ['### Editor reads', '', 'No new or increased warnings in comparable cases.', ''];
const reproduce = ['Reproduce with `bun run bench:actions --work`.', ''];
function compared(...cases: Case[]) {
  const base = cases.map(([peak, limit], id) => ({ ...row, action: `case ${id}`, peak, limit }));
  const head = cases.map(([, , peak, limit], id) => ({ ...base[id]!, peak, limit }));
  return renderWork({ ...report, rows: head }, { ...report, rows: base });
}
function line(id: number, detail: string) {
  return `- **case ${id}** (8 paragraphs, 1 run per plain paragraph, input) · \`${row.read}.${row.counter}\` ${detail}. Owner \`${row.owner}\`. No caller recorded.`;
}

test('a changed target without a new warning is listed instead of the all-clear message', () => {
  for (const [values, detail] of [
    [[2, 1, 3, 3], 'peak 2 → 3, target 1 → 3'],
    [[1, 1, 3, 3], 'peak 1 → 3, target 1 → 3'],
    [[2, 1, 2, 3], 'peak 2 → 2, target 1 → 3'],
    [[3, 1, 2, 3], 'peak 3 → 2, target 1 → 3'],
    [[5, 3, 5, 1], 'peak 5 → 5, target 3 → 1'],
    [[1, 3, 1, 1], 'peak 1 → 1, target 3 → 1'],
    [[0, 0, 127, 127], 'peak 0 → 127, target 0 → 127'],
    [[1, 1, 0, 0], 'peak 1 → 0, target 1 → 0'],
  ] as [Case, string][])
    expect(compared(values)).toEqual([
      '### Editor reads',
      '',
      '1 target changed without a new or increased warning.',
      '',
      line(0, detail),
      '',
      ...reproduce,
    ]);
});

test('a warning with a changed target is listed once with both targets', () => {
  for (const [values, detail] of [
    [[2, 1, 5, 3], 'peak 2 → 5, target 1 → 3'],
    [[2, 2, 2, 1], 'peak 2 → 2, target 2 → 1'],
    [[0, 0, 2, 1], 'peak 0 → 2, target 0 → 1'],
  ] as [Case, string][])
    expect(compared(values)).toEqual(['### Editor reads', '', line(0, detail), '', ...reproduce]);
});

test('an unchanged target keeps its output', () => {
  for (const values of [
    [1, 3, 2, 3],
    [3, 1, 2, 1],
    [2, 1, 2, 1],
    [0, 0, 0, 0],
  ] as Case[])
    expect(compared(values)).toEqual(quiet);
  const warning = line(0, 'peak 2 → 3, target 1');
  expect(compared([2, 1, 3, 1])).toEqual(['### Editor reads', '', warning, '', ...reproduce]);
});

test('warnings come before changed targets, and increased peaks come before other targets', () => {
  expect(compared([2, 1, 2, 3], [2, 1, 3, 3], [1, 1, 2, 1], [2, 1, 5, 3], [1, 1, 2, 2])).toEqual([
    '### Editor reads',
    '',
    line(2, 'peak 1 → 2, target 1'),
    line(3, 'peak 2 → 5, target 1 → 3'),
    '',
    '3 targets changed without a new or increased warning.',
    '',
    line(1, 'peak 2 → 3, target 1 → 3'),
    line(4, 'peak 1 → 2, target 1 → 2'),
    line(0, 'peak 2 → 2, target 1 → 3'),
    '',
    ...reproduce,
  ]);
});

test('the changed target list stops at five and counts the rest', () => {
  const same: Case = [2, 1, 2, 3];
  const more: Case = [2, 1, 3, 3];
  for (const [count, rest] of [
    [5, undefined],
    [6, 'See the benchmark artifact for 1 more target change.'],
    [7, 'See the benchmark artifact for 2 more target changes.'],
  ] as const) {
    // Only the last case has a higher peak. The cap must not hide it.
    const lines = compared(...Array.from({ length: count - 1 }, () => same), more);
    expect(lines).toEqual([
      '### Editor reads',
      '',
      `${count} targets changed without a new or increased warning.`,
      '',
      line(count - 1, 'peak 2 → 3, target 1 → 3'),
      ...[0, 1, 2, 3].map((id) => line(id, 'peak 2 → 2, target 1 → 3')),
      ...(rest ? [rest] : []),
      '',
      ...reproduce,
    ]);
  }
});

const steady: Case = [1, 1, 2, 1];
const steadyLines = [0, 1, 2, 3, 4].map((id) => line(id, 'peak 1 → 2, target 1'));

test('the warning list stops at five and counts changed targets on hidden warnings', () => {
  const raised: Case = [2, 1, 5, 3];
  const fromZero: Case = [0, 0, 2, 1];
  const text = 'See the benchmark artifact for';
  for (const [hidden, rest] of [
    [[], undefined],
    [[steady, steady], `${text} 2 more warnings.`],
    [[raised], `${text} 1 more warning, including 1 with a changed target.`],
    [[fromZero], `${text} 1 more warning, including 1 with a changed target.`],
    [[steady, raised], `${text} 2 more warnings, including 1 with a changed target.`],
    [[raised, steady, fromZero], `${text} 3 more warnings, including 2 with a changed target.`],
  ] as [Case[], string | undefined][])
    expect(compared(...Array.from({ length: 5 }, () => steady), ...hidden)).toEqual([
      '### Editor reads',
      '',
      ...steadyLines,
      ...(rest ? [rest] : []),
      '',
      ...reproduce,
    ]);
});

test('a changed target on a visible warning does not change the count of hidden warnings', () => {
  const lines = compared([2, 1, 5, 3], ...Array.from({ length: 6 }, () => steady));
  expect(lines).toContain(line(0, 'peak 2 → 5, target 1 → 3'));
  expect(lines).toContain('See the benchmark artifact for 2 more warnings.');
});

test('the changed target list counts higher peaks after its limit', () => {
  const same: Case = [2, 1, 2, 3];
  const more: Case = [2, 1, 3, 3];
  for (const [cases, rest] of [
    [[more], '1 more target change, including 1 with a higher peak.'],
    [[same], '1 more target change.'],
    [[same, more], '2 more target changes, including 1 with a higher peak.'],
    [[more, more], '2 more target changes, including 2 with a higher peak.'],
  ] as [Case[], string][]) {
    const lines = compared(...cases, ...Array.from({ length: 5 }, () => more));
    expect(lines.filter((text) => text.startsWith('- '))).toHaveLength(5);
    expect(lines).toContain(`See the benchmark artifact for ${rest}`);
  }
});

test('long warning and target lists each have their own count', () => {
  const same: Case = [2, 1, 2, 3];
  const more: Case = [2, 1, 3, 3];
  expect(
    compared(
      ...Array.from({ length: 5 }, () => steady),
      [2, 2, 2, 1],
      ...Array.from({ length: 6 }, () => more),
      same
    )
  ).toEqual([
    '### Editor reads',
    '',
    ...steadyLines,
    'See the benchmark artifact for 1 more warning, including 1 with a changed target.',
    '',
    '7 targets changed without a new or increased warning.',
    '',
    ...[6, 7, 8, 9, 10].map((id) => line(id, 'peak 2 → 3, target 1 → 3')),
    'See the benchmark artifact for 2 more target changes, including 1 with a higher peak.',
    '',
    ...reproduce,
  ]);
});

test('changed targets stay visible next to new and removed measurements', () => {
  const before = { ...row, action: 'case 0', peak: 2, limit: 1 };
  const after = { ...before, peak: 3, limit: 3 };
  const other = { ...row, action: 'other' };
  const name = `- **other** (8 paragraphs, 1 run per plain paragraph, input) · \`${row.read}.${row.counter}\`.`;
  const target = [
    '1 target changed without a new or increased warning.',
    '',
    line(0, 'peak 2 → 3, target 1 → 3'),
    '',
    ...reproduce,
  ];
  const one = { ...report, rows: [before] };
  expect(renderWork({ ...report, rows: [after, other] }, one)).toEqual([
    '### Editor reads',
    '',
    'Baseline unavailable for 1 of 2 measurements: not in the base report.',
    '',
    name,
    '',
    ...target,
  ]);
  expect(renderWork({ ...report, rows: [after] }, { ...report, rows: [before, other] })).toEqual([
    '### Editor reads',
    '',
    '1 baseline measurement missing from this run.',
    '',
    name,
    '',
    ...target,
  ]);
});

test('reports that cannot be compared show no changed target', () => {
  const head = { ...report, rows: [{ ...row, peak: 3, limit: 3 }] };
  for (const base of [
    undefined,
    { ...report, fixture: 'other' },
    { ...report, runtime: 'other' },
    { ...report, rows: [{ ...row, size: 1024 }] },
  ]) {
    const text = renderWork(head, base).join('\n');
    expect(text).toContain('Baseline unavailable for 1 of 1 measurements');
    expect(text).not.toContain('→');
    expect(text).not.toContain('changed without');
    expect(text).not.toContain('No new or increased warnings');
  }
});

test('missing case, changed fixture, runtime and absent baseline never become a zero', () => {
  const versions = 'the reports use different fixtures or runtime versions';
  for (const [base, reason] of [
    [undefined, 'no base report was supplied'],
    [{ ...report, fixture: 'other' }, versions],
    [{ ...report, runtime: 'other' }, versions],
    [{ ...report, rows: [{ ...row, size: 1024 }] }, 'not in the base report'],
  ] as [typeof report | undefined, string][]) {
    expect(workChanges(report, base)).toEqual({ changes: [], unavailable: 1 });
    const text = renderWork(report, base).join('\n');
    expect(text).toContain(`Baseline unavailable for 1 of 1 measurements: ${reason}.`);
    expect(text).not.toContain('No new or increased warnings');
  }
  expect(() => workReport([row])).toThrow('Missing measurements');
  expect(() => workReport([row, row])).toThrow('Unexpected measurement');
});

const commit = '0123456789abcdef0123456789abcdef01234567';

test('a missing base report names its reason, and a command only when one can reproduce it', () => {
  const text = (missing: BaseSource['missing']) =>
    renderWork(report, undefined, { missing, commit }).join('\n');
  expect(text('failed')).toContain(
    `for 1 of 1 measurements: the read check failed on base commit \`${commit}\`.`
  );
  expect(text('failed')).toContain('`bun run bench:actions --work` on the base commit.');
  expect(text('failed')).toContain('The **Measure editor reads** step log has the error.');
  expect(text('unreadable')).toContain(
    `for 1 of 1 measurements: the head cannot read the report from base commit \`${commit}\`.`
  );
  expect(text('unreadable')).toContain(
    'The report format can differ between the commits. The **Render comment** step log has the error.'
  );
  expect(text('no-tool')).toContain(`base commit \`${commit}\` has no editor read report.`);
  expect(text('no-commit')).toContain('the base commit is not available.');
  // The base command passes or cannot run in these cases, so it shows no error.
  for (const missing of ['unreadable', 'no-tool', 'no-commit'] as const) {
    expect(text(missing)).not.toContain('bench:actions');
    expect(text(missing)).not.toContain('can pass on the head');
  }
  // The head row has a peak of 2 and a target of 1.
  for (const missing of ['failed', 'unreadable', 'no-tool', 'no-commit'] as const) {
    expect(text(missing)).toContain('Head measurements above target: 1. Without a baseline,');
    expect(text(missing)).not.toContain('No new or increased warnings');
  }
});

test('a missing base report accepts only known reasons and full commit IDs', () => {
  for (const missing of ['', 'other', 'constructor', '__proto__', '<img src=x>'])
    expect(() => renderWork(report, undefined, { missing } as BaseSource)).toThrow(
      'Unknown reason'
    );
  const bad = ['', 'main', commit.slice(1), commit + '0', commit + '\n', '`' + commit.slice(1)];
  for (const value of bad)
    expect(() => renderWork(report, report, { commit: value })).toThrow('full commit ID');
});

test('new measurements are named, and a complete comparison does not change', () => {
  const added = Array.from({ length: 7 }, (_, index) => ({ ...row, action: `added ${index}` }));
  const head = { ...report, rows: [...report.rows, ...added] };
  const text = renderWork(head, report, { commit }).join('\n');
  expect(text).toContain('for 7 of 8 measurements: not in the base report.');
  for (const [index, { action }] of added.entries())
    expect(text.includes(`- **${action}** (8 paragraphs, 1 run per`)).toBe(index < 5);
  expect(text).toContain('Check the benchmark artifact for 2 more.');
  expect(text).toContain('No new or increased warnings in comparable cases.');
  expect(text).toContain('Reproduce with `bun run bench:actions --work`.');
  expect(renderWork(report, report, { commit })).toEqual([
    '### Editor reads',
    '',
    'No new or increased warnings in comparable cases.',
    '',
  ]);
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

test('the report needs one row for the first PageUp and PageDown at each size', () => {
  const complete = expectedRows();
  const keys = complete.filter((r) => r.action.includes('Page'));
  expect(keys.map((r) => [r.action, r.size, r.read, r.counter, r.limit])).toEqual(
    [16, 1024].flatMap((size) =>
      ['first PageUp', 'first PageDown'].map((action) => [
        action,
        size,
        'layout.lines',
        'otherPageVisits',
        0,
      ])
    )
  );
  for (const missing of keys)
    expect(() => workReport(complete.filter((r) => r !== missing))).toThrow(
      `Missing measurements: ["${missing.action}",${missing.size},`
    );
  // A repeated key has an enforced limit of zero and no row.
  expect(pageRow('repeated PageUp', 1024, 1, [])).toBeUndefined();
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
