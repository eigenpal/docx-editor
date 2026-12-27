import { expect, test } from 'bun:test';
import { checkWriterCoverage, observedFirstWriter, runWriterChecks } from './mixed-coverage.mjs';

const reader = 'observer';
const apply = (update: string) => ({ peer: reader, command: 'apply', update });
const batch = (updates: string[]) => [
  ...updates.flatMap((update) => [apply(update), apply(update)]),
  { peer: reader, command: 'snapshot' },
  { peer: reader, command: 'export' },
];
const a = ['one', 'two'];
const b = ['three'];
const forward = [...batch(a), ...batch(b)];

test('count each writer only after both copies, editor reads, and exports', () => {
  expect(observedFirstWriter(forward, reader, a, b)).toBe('Alice');
  expect(observedFirstWriter([...batch(b), ...batch(a)], reader, a, b)).toBe('Bob');
  for (const i of forward.keys()) {
    expect(() => observedFirstWriter(forward.toSpliced(i, 1), reader, a, b)).toThrow();
    expect(() =>
      observedFirstWriter(forward.with(i, { ...forward[i]!, peer: 'other' }), reader, a, b)
    ).toThrow();
  }
  expect(() => observedFirstWriter([...forward, apply('extra')], reader, a, b)).toThrow();
  expect(() => observedFirstWriter(forward.with(1, apply('three')), reader, a, b)).toThrow();
  expect(() => observedFirstWriter(forward, reader, [], b)).toThrow();
  expect(() => observedFirstWriter(forward, reader, a, a)).toThrow();
});

const c = 'candidate';
const r = 'release';
const mixed = [
  [c, c, c, r],
  [c, c, r, c],
  [c, r, c, c],
  [r, r, r, c],
  [r, r, c, r],
  [r, c, r, r],
];
function records(seed: number, groups = mixed) {
  return groups.flatMap(([creator, alice, bob, carol]) =>
    ['Alice', 'Bob'].map((first) => ({ seed, creator, alice, bob, carol, first }))
  );
}

test('require both creators, each version assignment, and both orders for every seed', () => {
  const seeds = [592, 2180];
  const rows = seeds.flatMap((seed) => records(seed));
  const check = (input: typeof rows) => checkWriterCoverage(seeds, input, 'mixed');
  check(rows.toReversed());
  expect(() => check([])).toThrow(/Missing.*seed=592/);
  expect(() => check(records(2180))).toThrow(/Missing.*seed=592/);
  for (const i of rows.keys()) {
    expect(() => check(rows.toSpliced(i, 1))).toThrow(/Missing.*creator=.*Carol=.*first=/);
    expect(() => check(rows.with(i, rows[(i + 1) % rows.length]!))).toThrow(/repeated/);
  }
  expect(() =>
    checkWriterCoverage(seeds, [{ ...rows[0]!, alice: [c] }, ...rows.slice(1)], 'mixed')
  ).toThrow(/Unexpected/);
  for (const key of Object.keys(rows[0]!)) {
    expect(() => check(rows.with(0, { ...rows[0]!, [key]: 'wrong' }))).toThrow(/Unexpected/);
  }
});

test('a candidate alone cannot stand in for a released writer', () => {
  const rows = records(-1, [[c, c, c, c]]);
  checkWriterCoverage([-1], rows, 'candidate');
  expect(() => checkWriterCoverage([-1], rows, 'mixed')).toThrow(/Unexpected/);
  expect(() => checkWriterCoverage([-1], records(-1), 'candidate')).toThrow(/Unexpected/);
  expect(() => checkWriterCoverage([-1], rows.slice(1), 'candidate')).toThrow(/Missing/);
  expect(() => checkWriterCoverage([], [], 'mixed')).toThrow();
  expect(() => checkWriterCoverage([0, 0], records(0), 'mixed')).toThrow();
});

test('both runners reject an incomplete schedule before reporting success', async () => {
  for (const mode of ['candidate', 'mixed']) {
    const context = {};
    const trace = ['previous'];
    const run = async (seed: number, creates: boolean, rows: ReturnType<typeof records>) => {
      expect(trace).toHaveLength(0);
      expect(context).toMatchObject({
        phase: mode === 'candidate' ? 'candidate-only' : 'mixed',
        seed,
      });
      trace.push('delivery');
      const roles =
        mode === 'candidate' ? [[c, c, c, c]] : mixed.filter(([v]) => v === (creates ? c : r));
      rows.push(...records(seed, roles).slice(1));
    };
    await expect(runWriterChecks(mode, [1, 2], context, trace, run)).rejects.toThrow(/Missing/);
    expect(context).toMatchObject({ phase: mode + '-coverage', seed: null });
    expect(context).not.toHaveProperty('candidateCreates');
    expect(trace).toHaveLength(0);
    await expect(runWriterChecks(mode, [-7], context, trace, run)).rejects.toThrow(/Missing/);
    expect(context).toMatchObject({ phase: mode + '-coverage', seed: -7 });
  }
});

test('a failed rotation keeps the earlier observations and the failing trace', async () => {
  const context = { release: 'fixture' };
  const trace: string[] = [];
  const run = async (seed: number, creates: boolean, rows: ReturnType<typeof records>) => {
    const completed = records(
      seed,
      mixed.filter(([v]) => v === (creates ? c : r))
    );
    trace.push('start');
    if (seed === 2) {
      rows.push(...completed.slice(0, 2));
      throw new Error('lost text');
    }
    rows.push(...completed);
  };
  await expect(runWriterChecks('mixed', [1, 2], context, trace, run)).rejects.toThrow('lost text');
  expect(context).toMatchObject({
    phase: 'mixed',
    release: 'fixture',
    seed: 2,
    candidateCreates: false,
    afterUndo: [
      ...records(1, mixed.slice(3)),
      ...records(1, mixed.slice(0, 3)),
      ...records(2, [mixed[3]!]),
    ],
  });
  expect(trace).toEqual(['start']);
});
