import { expect, test } from 'bun:test';
import {
  checkInventory,
  checkTrial,
  editorTrials,
  readEvidence,
  removeResolved,
  type Failure,
  type Evidence,
} from './baseline.ts';

const trials = [...editorTrials()];
const records = checkInventory(trials, readEvidence());
for (const trial of trials) {
  const record = records.get(trial.id)!;
  const label = record.failure ? 'known failure ' + record.failure.issue : 'required result';
  test(`${label} — ${trial.id}`, async () => {
    const result = await checkTrial(trial, record);
    expect(result).toEqual({ id: trial.id, status: record.failure ? 'known' : 'matched' });
  });
}

test('removing, adding, or duplicating a schedule requires a review', () => {
  const a = { id: 'a' },
    b = { id: 'b' };
  expect(() => checkInventory([a], [a, b])).toThrow('Missing schedule b');
  expect(() => checkInventory([a, b], [a])).toThrow('Missing baseline entry b');
  expect(() => checkInventory([a, a], [a])).toThrow('Duplicate schedule a');
  expect(() => checkInventory([a], [a, a])).toThrow('Duplicate schedule a');
  expect(() => checkInventory([], [])).toThrow('Empty schedule');
});

test('only an exact known failure can match the record', async () => {
  const id = 'synthetic';
  const failure = {
    checkpoint: 'joined',
    readers: ['Alice', 'Bob', 'fresh', 'DOCX'],
    kind: 'loss',
    expected: ['AXY'],
    actual: ['A'],
  };
  const entry = { id, failure: { ...failure, issue: '#1' } };
  const check = (result: Failure | null, record: Evidence = entry) =>
    checkTrial({ id, name: id, run: async () => result }, record);
  expect((await check(failure)).status).toBe('known');
  expect((await check(null)).status).toBe('stale');
  expect((await check(failure, { id })).status).toBe('new');
  expect((await check(null, { id })).status).toBe('matched');
  for (const change of [
    { checkpoint: 'undone' },
    { readers: ['Bob'] },
    { kind: 'duplication' },
    { expected: ['AYX'] },
    { actual: ['AY'] },
    { format: { expected: 'X', actual: '' } },
  ]) {
    expect((await check({ ...failure, ...change })).status).toBe('changed');
  }
  const broken = await checkTrial(
    {
      id,
      name: id,
      run: async () => {
        throw new Error('fresh read failed');
      },
    },
    entry
  );
  expect(broken.status).toBe('incomplete');
});

test('a reviewed PB reference must cover the named case', () => {
  const trial = { id: 'example', name: 'Carol delete, A=1, B=2, C=3' };
  const row = (issue: string) => ({
    id: trial.id,
    failure: {
      issue,
      checkpoint: 'join undo',
      kind: 'loss',
      readers: ['Bob'],
      expected: ['Y'],
      actual: [''],
    },
  });
  expect(() => checkInventory([trial], [row('PB-10')])).toThrow('Invalid issue');
  expect(() => checkInventory([trial], [row('PB-12')])).not.toThrow();
  expect(() => checkInventory([trial], [row('')])).toThrow('Invalid issue');
  expect(() => readEvidence('{"id":"test","failure":null}')).toThrow('Missing issue');
});

test('pruning removes only resolved failures after a complete run', () => {
  const rows = ['stale', 'known', 'changed', 'new', 'matched'].map((status) => ({
    id: status,
    status,
  }));
  const raw =
    rows
      .map(({ id }) =>
        JSON.stringify(id === 'matched' || id === 'new' ? { id } : { id, failure: { issue: '#1' } })
      )
      .join('\n') + '\n';
  const expected = raw.replace('{"id":"stale","failure":{"issue":"#1"}}', '{"id":"stale"}');
  expect(removeResolved(raw, rows)).toBe(expected);
  expect(() => removeResolved(raw, rows.slice(1))).toThrow('Incomplete run');
  expect(() =>
    removeResolved(raw, [...rows.slice(1), { id: 'stale', status: 'incomplete' }])
  ).toThrow('Incomplete run');
  expect(() => removeResolved(raw, [...rows.slice(1), rows[1]!])).toThrow('Duplicate result');
});
