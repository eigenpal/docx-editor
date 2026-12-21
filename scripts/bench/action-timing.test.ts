import { expect, test } from 'bun:test';
import { visibleTiming, type ActionSample } from './action-timing.ts';

function sample(index: number, visibleMs: number): ActionSample {
  return {
    sequence: index + 1,
    input: index % 2 ? 'next' : 'first',
    visibleMs,
    pendingAtInput: index === 1,
    pendingAtFrame: index === 0,
  };
}
test('report every breach including equality and a delayed next input despite a fast median', () => {
  const values = [199.99, 200, 201, 12, 10, 14, 9, 10];
  const result = visibleTiming(values.map((value, index) => sample(index, value)));
  expect(result.breaches).toEqual([
    { sequence: 2, input: 'next', visibleMs: 200 },
    { sequence: 3, input: 'first', visibleMs: 201 },
  ]);
  expect(result.next).toEqual({ count: 4, medianMs: 13, p95Ms: 200, maxMs: 200 });
  expect(result.pendingFrames).toBe(1);
  expect(result.overlappingInputs).toBe(1);
});

test('reject missing, reordered, stale and invalid measurements', () => {
  for (const pair of [
    [],
    [sample(0, 1)],
    [sample(1, 1), sample(0, 1)],
    [sample(0, 1), sample(0, 1)],
    [sample(0, -1), sample(1, 1)],
    [sample(0, 1), { ...sample(1, 1), pendingAtFrame: undefined! }],
    [sample(0, NaN), sample(1, 1)],
  ])
    expect(() => visibleTiming(pair)).toThrow();
});
