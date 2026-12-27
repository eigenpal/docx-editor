import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import manifestFile from './action-cases.json';
import { compare, main, missingResults, runCases, unknownResults } from './action-coverage.ts';

const route = 'read:snapshot';
const unknown = (check: unknown, runner = 'reads') =>
  `Unknown result check ${JSON.stringify(check)} from ${runner}. Add the name to checks in a ${runner} case in scripts/bench/action-cases.json, or correct the name passed to checked().`;
const missing = (check: string) =>
  'Missing result check: selectionFields ' + route + '. No evidence from ' + check;

// One row for each read check in the manifest, as checked() records it.
const readRows = Object.entries<{ runner: string; routes: string[]; checks?: string[] }>(
  manifestFile.cases
).flatMap(([id, { runner, routes, checks = [id] }]) =>
  runner === 'reads' ? checks.map((action) => ({ action, routes })) : []
);
const field = (size: number) => ({ action: 'selection-fields-' + size, routes: [route] });
const without = (name: string) => readRows.filter(({ action }) => action !== name);
const results = (rows: typeof readRows, runner = 'reads') =>
  new Map([[runner, new Map(rows.map(({ action, routes }) => [action, new Set(routes)]))]]);

test('a forgotten size, a typo, and a deleted size keep separate errors', () => {
  const both = (rows: typeof readRows) => {
    const run = results(rows);
    return [...missingResults(manifestFile.cases, run), ...unknownResults(manifestFile.cases, run)];
  };
  expect(both(readRows)).toEqual([]);
  expect(both([...readRows, field(4096)])).toEqual([unknown('selection-fields-4096')]);
  expect(both([...without('selection-fields-1024'), field(1042)])).toEqual([
    missing('selection-fields-1024'),
    unknown('selection-fields-1042'),
  ]);
  expect(both(without('selection-fields-1024'))).toEqual([missing('selection-fields-1024')]);
});

test('a name removed only from the manifest fails with and without a base', () => {
  const item = { runner: 'reads', fixture: 'one', expected: 'one', limits: 'one', routes: [route] };
  const manifest = (checks: string[]) => ({
    cases: { fields: { ...item, checks } },
    exclusions: {},
    reviews: {},
  });
  const current = manifest(['selection-fields-8']);
  const prior = manifest(['selection-fields-8', 'selection-fields-1024']);
  const run = results([field(8), field(1024)]);
  expect(missingResults(current.cases, run)).toEqual([]);
  expect(unknownResults(current.cases, run)).toEqual([unknown('selection-fields-1024')]);
  expect(compare([route], [route], prior, current, run).errors).toEqual([
    'Lost coverage: fields ' + route,
  ]);
});

test('each runner owns its names, and a runner that did not start reports nothing', () => {
  const names = (runner: string, ...actions: string[]) =>
    results(
      actions.map((action) => ({ action, routes: [route] })),
      runner
    );
  const check = (run: ReturnType<typeof results>) => unknownResults(manifestFile.cases, run);
  expect(check(new Map())).toEqual([]);
  expect(check(new Map([['selection', new Map()]]))).toEqual([]);
  // These cases have no checks list, so each uses its case ID.
  for (const [runner, id] of [
    ['format', 'format'],
    ['selection', 'drag'],
    ['typing', 'typing'],
    ['reads', 'chartControls'],
  ] as const)
    expect(check(names(runner, id))).toEqual([]);
  expect(check(names('reads', 'drag'))).toEqual([unknown('drag')]);
  expect(check(names('selection', 'drag', 'typing'))).toEqual([unknown('typing', 'selection')]);
  // A case ID is not a result name when the case lists its checks.
  expect(check(names('reads', 'selectionFields', 'constructor'))).toEqual([
    unknown('selectionFields'),
    unknown('constructor'),
  ]);
});

test('repeated and malformed records cannot pass as declared names', () => {
  const read = (...lines: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), 'action-records-'));
    try {
      const run = runCases(dir, ['reads'], (_, output) =>
        writeFileSync(join(output, 'results'), lines.join('\n') + '\n')
      );
      return [...run.missing, ...unknownResults(manifestFile.cases, run.results)];
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const row = (action?: unknown) => JSON.stringify({ action, routes: [route] });
  const duplicate = (name: string) =>
    'Duplicate result for reads check ' + name + '. Use a distinct check name.';
  expect(read(row('selection-fields-8'))).toEqual([]);
  expect(read(row('selection-fields-8'), row('selection-fields-8'))).toEqual([
    duplicate('selection-fields-8'),
  ]);
  expect(read(row('selection-fields-9'), row('selection-fields-9'))).toEqual([
    duplicate('selection-fields-9'),
    unknown('selection-fields-9'),
  ]);
  for (const name of [undefined, null, '', 'selection-fields-8 ', 8, ['selection-fields-8']])
    expect(read(row(name))).toEqual([unknown(name)]);
  for (const line of ['{"action":"selection-fields-8"', 'null', '{"action":"selection-fields-8"}'])
    expect(() => read(line)).toThrow();
});

// Write the read evidence in place of the real runs. The injected runner starts no tests.
function command(mode: string, rows: typeof readRows) {
  const started: string[] = [];
  const error = spyOn(console, 'error').mockImplementation(() => {});
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);
  const code = process.exitCode;
  try {
    main([mode, '--base', 'HEAD'], (name, output) => {
      started.push(name);
      if (name === 'reads')
        writeFileSync(join(output, 'results'), rows.map((row) => JSON.stringify(row)).join('\n'));
    });
    const errors: string[] =
      mode === '--triage'
        ? JSON.parse(String(stdout.mock.calls[0]![0])).errors
        : error.mock.calls.map(([line]) => line);
    return { started, code: process.exitCode, errors };
  } finally {
    process.exitCode = code ?? 0;
    error.mockRestore();
    warn.mockRestore();
    stdout.mockRestore();
  }
}

test('the consumer command names an unknown check from its one read run', () => {
  // These rows carry no frames or callers. Each of those problems keeps its own error.
  const complete = command('--consumers', readRows);
  const added = (rows: typeof readRows) => {
    const run = command('--consumers', rows);
    expect(run.started).toEqual(['reads']);
    expect(run.code).toBe(1);
    const extra = run.errors.filter((line) => !complete.errors.includes(line));
    expect(run.errors).toHaveLength(complete.errors.length + extra.length);
    return extra;
  };
  expect(complete.errors.filter((line) => /^(Unknown|Missing) result/.test(line))).toEqual([]);
  expect(added([...readRows, field(4096)])).toEqual([unknown('selection-fields-4096')]);
  expect(added([...without('selection-fields-1024'), field(1042)])).toEqual([
    missing('selection-fields-1024'),
    unknown('selection-fields-1042'),
  ]);
});

for (const mode of ['--coverage', '--triage'])
  test(
    mode + ' fails and names an unknown size, and starts each run once',
    () => {
      const run = command(mode, [...readRows, field(4096)]);
      expect(run.started).toEqual(['reads', 'format']);
      expect(run.code).toBe(1);
      expect(run.errors.filter((line) => line.startsWith('Unknown'))).toEqual([
        unknown('selection-fields-4096'),
      ]);
    },
    60_000
  );
