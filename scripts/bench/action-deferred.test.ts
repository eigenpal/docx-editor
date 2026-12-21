import { expect, test } from 'bun:test';
import type { SemanticLayout } from '../../packages/core/src/layout/semantic-records.ts';
import type { LayoutSteps } from '../../packages/core/src/layout/layout-steps.ts';
import { layoutTrace } from './action-deferred.ts';

function fixture(limit = 16) {
  let time = 0;
  let revision = 72345;
  let publications = 0;
  const trace = layoutTrace(() => time, limit);
  const previous = {
    pages: Array.from({ length: 20 }, () => ({})),
    text: 'private',
  } as unknown as SemanticLayout;
  const layout = trace.observe({
    now: () => time,
    view: () => ({ requestAnimationFrame: () => 1 }) as unknown as Window,
    revision: () => revision,
    current: () => previous,
    snapshot: () => () => {},
    pageAfterView: () => 1,
    publish: () => {
      publications++;
    },
  });
  function* steps(restorable: boolean): LayoutSteps<SemanticLayout> {
    time += 45;
    yield { pages: previous.pages.slice(0, 2), finalize: () => previous, restorable };
    time += 5;
    yield;
    time += 10;
    return previous;
  }
  return {
    trace,
    layout,
    input: () => trace.input(time),
    change: () => {
      revision++;
    },
    run: (restorable = true) => layout.run(steps(restorable), revision),
    publications: () => publications,
  };
}

test('finish during the next input keeps the earlier owner even at the same revision', () => {
  const f = fixture();
  f.input();
  f.run();
  f.input();
  f.layout.finish();
  f.run(false);
  f.layout.abandon();
  const result = f.trace.finish();
  expect(f.publications()).toBe(2);
  expect(result).toEqual(
    [1, 2].map((sequence) => ({
      sequence,
      beginMs: sequence === 1 ? 0 : 15,
      returnMs: sequence === 1 ? 45 : 60,
      endMs: sequence === 1 ? 60 : 75,
      preview: true,
      foregroundSteps: 1,
      deferredSteps: 2,
      outcome: 'published',
    }))
  );
  expect(JSON.stringify(result)).not.toMatch(/private|72345|pages|revision|timestamp/);
});

test('stale, abandoned, and cancelled passes do not publish', () => {
  const f = fixture();
  f.input();
  f.run();
  f.change();
  f.layout.finish();
  f.run();
  f.layout.abandon();
  f.run();
  f.layout.cancel();
  expect(f.publications()).toBe(0);
  expect(f.trace.finish().map(({ outcome, deferredSteps }) => [outcome, deferredSteps])).toEqual([
    ['stale', 2],
    ['superseded', 0],
    ['cancelled', 0],
  ]);
});

test('absent, unfinished, and truncated measurements fail without changing layout', () => {
  const f = fixture(1);
  expect(() => fixture().trace.finish()).toThrow('Incomplete');
  f.input();
  f.run();
  f.layout.finish();
  f.run();
  f.layout.finish();
  expect(f.publications()).toBe(2);
  expect(() => f.trace.finish()).toThrow('Incomplete');
  const g = fixture();
  g.input();
  g.run();
  expect(() => g.trace.finish()).toThrow('Incomplete');
  g.layout.finish();
  expect(g.publications()).toBe(1);
  expect(() => g.input()).toThrow();
});

test('disposal stops recording without cancelling or retaining a live editor pass', () => {
  const f = fixture();
  f.input();
  f.run();
  f.trace.dispose();
  expect(f.layout.pending()).toBe(true);
  f.layout.finish();
  expect(f.publications()).toBe(1);
  expect(() => f.trace.finish()).toThrow('Incomplete');
  expect(() => layoutTrace(() => 0, 0)).toThrow('Invalid pass limit');
  const trace = layoutTrace(() => 10);
  trace.input(5);
  for (const invalid of [4, 11, NaN])
    expect(() => trace.input(invalid)).toThrow('Invalid layout input');
});
