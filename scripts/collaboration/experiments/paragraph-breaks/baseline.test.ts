import { expect, test } from 'bun:test';
import {
  checkInventory,
  checkTrial,
  classify,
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
    checkTrial(
      {
        id,
        name: id,
        run: async (observe) => {
          observe('joined', failure.expected);
          return result;
        },
      },
      record
    );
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

test('a change to the expected text or mark cannot resolve a failure', async () => {
  const id = 'synthetic';
  const record = {
    id,
    failure: {
      issue: '#1',
      checkpoint: 'join undo',
      readers: ['Alice', 'Bob', 'Carol', 'fresh', 'DOCX'],
      kind: 'formatting',
      expected: ['A', 'XY'],
      actual: ['A', 'XY'],
      format: { expected: 'X', actual: '' },
    },
  };
  const check = (expected: string[], bold: string, checkpoint = 'join undo') =>
    checkTrial(
      {
        id,
        name: id,
        run: async (observe) => {
          observe(checkpoint, expected, bold);
          return null;
        },
      },
      record
    );
  expect((await check(['A', 'XY'], 'X')).status).toBe('stale');
  expect((await check(['A', 'XY'], 'X', 'join')).status).toBe('incomplete');
  const raw = JSON.stringify(record) + '\n';
  for (const result of [await check(['A', 'XY'], ''), await check(['AXY', ''], 'X')]) {
    expect(result.status).toBe('changed expectation');
    expect(removeResolved(raw, [result])).toBe(raw);
  }
});

test('a passing pair cannot erase an earlier expectation for another checkpoint', async () => {
  const trial = trials.find((entry) => entry.name === 'observed deletion')!;
  const expected = { joined: ['A'], undone: ['A', 'X'], redone: ['A'] };
  const result = await checkTrial(trial, {
    id: trial.id,
    failure: {
      checkpoint: 'joined',
      readers: ['Alice', 'Bob', 'fresh', 'DOCX'],
      kind: 'loss',
      expected,
      actual: { joined: [''] },
      issue: '#1',
    },
  });
  expect(result.status).toBe('changed expectation');
});

test('fixing a join cannot conceal a revised expectation for a later undo', async () => {
  const id = 'history/Carol inside, A=1, B=2, C=3';
  const record: Evidence = {
    id,
    history: [
      ['join', ['AXY']],
      ['Carol receives', ['AXY']],
      ['Carol edits', ['AXqY']],
      ['join undo', ['A', 'XqY']],
      ['join redo', ['AXqY']],
    ],
    failure: {
      issue: '#2947',
      checkpoint: 'join',
      readers: ['Alice', 'Bob', 'fresh', 'DOCX'],
      kind: 'loss',
      expected: ['AXY'],
      actual: ['A'],
    },
  };
  const check = (undone: string[], bold = '', omitRedo = false) =>
    checkTrial(
      {
        id,
        name: id,
        run: async (observe) => {
          observe('join', ['AXY']);
          observe('Carol receives', ['AXY']);
          observe('Carol edits', ['AXqY']);
          observe('join undo', undone, bold);
          if (!omitRedo) observe('join redo', ['AXqY']);
          return null;
        },
      },
      record
    );
  const raw = JSON.stringify(record) + '\n';
  const correct = ['A', 'XqY'];
  for (const result of [await check(['AXqY', '']), await check(correct, 'X')]) {
    expect(result.status).toBe('changed expectation');
    expect(removeResolved(raw, [result])).toBe(raw);
  }
  expect((await check(correct, '', true)).status).toBe('incomplete');
  const fixed = await check(correct);
  expect(fixed.status).toBe('stale');
  expect(readEvidence(removeResolved(raw, [fixed]))).toEqual([{ id, history: record.history }]);
  expect(() => readEvidence(JSON.stringify({ id }))).toThrow('Missing history');
});

test('only equal text and boundaries can have a formatting-only failure', () => {
  expect(classify(['A', 'XY'], ['A', 'XY'])).toBe('formatting');
  expect(classify(['A', 'XY'], ['AXY', ''])).toBe('paragraph boundary');
  expect(classify(['A', 'XY'], ['A', 'X'])).toBe('loss');
  expect(classify(['A', 'XY'], ['A', 'YX'])).toBe('text order or content');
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
