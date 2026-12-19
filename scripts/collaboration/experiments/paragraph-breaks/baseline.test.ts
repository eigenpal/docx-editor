import { expect, test } from 'bun:test';
import {
  checkInventory,
  checkTrial,
  editorTrials,
  readEvidence,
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
    issue: 'example',
    checkpoint: 'joined',
    readers: ['Alice', 'Bob', 'fresh', 'DOCX'],
    kind: 'loss',
    expected: ['AXY'],
    actual: ['A'],
  };
  const entry = { id, failure };
  const check = (result: NonNullable<Evidence['failure']> | null, record: Evidence = entry) =>
    checkTrial({ id, run: async () => result }, record);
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
    { issue: 'different' },
  ]) {
    expect((await check({ ...failure, ...change })).status).toBe('changed');
  }
  const broken = await checkTrial(
    {
      id,
      run: async () => {
        throw new Error('fresh read failed');
      },
    },
    entry
  );
  expect(broken.status).toBe('incomplete');
});
