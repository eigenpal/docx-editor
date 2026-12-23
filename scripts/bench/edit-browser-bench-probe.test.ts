import { describe, expect, test } from 'bun:test';
import {
  type EnginePerf,
  engineWork,
  summarizeEngineStages,
  withSettledWork,
} from '../../e2e/edit-browser-bench-harness.js';
import { installMeasurementProbe, runEdit } from '../../e2e/edit-browser-bench-probe.js';
import { type BenchPage, PENDING, withBenchPage } from './edit-browser-bench-page.ts';

/**
 * The real probe and the real `runEdit`. Each engine snapshot carries its own numbers, so a
 * field that comes from the wrong moment is visible by value.
 *
 * Under `scripts/`, because `bun run test` does not walk `e2e/`.
 */
const FRAME: EnginePerf = {
  layoutMs: 11,
  paintMs: 12,
  selectionMs: 13,
  placed: 21,
  total: 4250,
  reusedPages: 23,
  fullPasses: 1,
  staleDiscards: 25,
  cancelledRuns: 26,
};
const SETTLED: EnginePerf = {
  layoutMs: 911,
  paintMs: 912,
  selectionMs: 913,
  placed: 2126,
  total: 4251,
  reusedPages: 519,
  fullPasses: 1,
  staleDiscards: 35,
  cancelledRuns: 36,
};
const IDLE: EnginePerf = { ...FRAME, layoutMs: 1, paintMs: 2, selectionMs: 3, placed: 4 };
/** The frame's durations with the finished pass's counters. */
const COMBINED: EnginePerf = { ...SETTLED, layoutMs: 11, paintMs: 12, selectionMs: 13 };
/** Virtual milliseconds from the commit to the end of the background pass: after the sample. */
const BACKGROUND_MS = 100;

const samples = () => window.__EDIT_BROWSER_BENCH__!.samples;

type Edit = {
  frame: EnginePerf | null;
  settled?: EnginePerf | null | 'removed';
  backgroundMs?: number;
  /** A second pass replaces the first one in a single task. */
  restarted?: boolean;
};

/** The engine reports `frame` once an edit commits and, if the pass is deferred, `settled` later. */
function withEdits<T>(edits: Edit[], body: (bench: BenchPage) => Promise<T>): Promise<T> {
  let perf: EnginePerf | null = IDLE;
  const type = (bench: BenchPage, text: string) => {
    const { frame, settled, backgroundMs = BACKGROUND_MS, restarted } = edits.shift()!;
    bench.input(text);
    setTimeout(() => {
      perf = frame;
      if (settled === undefined) return;
      const finish = () => {
        if (settled === 'removed') return bench.host.remove();
        perf = settled;
        bench.host.removeAttribute(PENDING);
      };
      const restart = () => {
        bench.host.removeAttribute(PENDING);
        bench.host.setAttribute(PENDING, '');
        setTimeout(finish, backgroundMs);
      };
      bench.host.setAttribute(PENDING, '');
      setTimeout(restarted ? restart : finish, backgroundMs);
    }, 0);
  };
  return withBenchPage(type, async (bench) => {
    bench.install(
      () => perf,
      () => (perf = IDLE)
    );
    await installMeasurementProbe(bench.page, 0);
    return body(bench);
  });
}

describe('one measured edit', () => {
  test('that finishes in the foreground reports its own frame snapshot', () =>
    withEdits([{ frame: FRAME }], async ({ page }) => {
      const sample = await runEdit(page, 'X', 'edit');
      expect(sample.engine).toEqual(FRAME);
      expect(sample).toEqual(samples()[0]!);
    }));

  test('that finishes in the background keeps the frame timings and takes the final counters', () =>
    withEdits([{ frame: FRAME, settled: SETTLED }], async ({ page }) => {
      const sample = await runEdit(page, 'X', 'edit');
      expect(sample.engine).toEqual(COMBINED);
      // Every other measurement is the one recorded at the frame, untouched.
      expect(samples()).toHaveLength(1);
      expect(sample).toEqual({ ...samples()[0]!, engine: COMBINED });
      expect(samples()[0]!.engine).toEqual(FRAME);
    }));

  test('does not take the counters of an earlier background pass', () => {
    const later = { ...FRAME, paintMs: 42, placed: 7 };
    return withEdits([{ frame: FRAME, settled: SETTLED }, { frame: later }], async ({ page }) => {
      expect((await runEdit(page, 'X', 'edit')).engine).toEqual(COMBINED);
      expect((await runEdit(page, 'X', 'edit')).engine).toEqual(later);
    });
  });

  test('that finishes in the background before the frame read reports the later paint', () =>
    withEdits([{ frame: FRAME, settled: SETTLED, backgroundMs: 1 }], async ({ page }) => {
      expect((await runEdit(page, 'X', 'edit')).engine).toEqual(SETTLED);
      expect(samples()[0]!.engine).toEqual(SETTLED);
    }));

  test('whose background pass restarts takes the counters of the last pass', () =>
    withEdits([{ frame: FRAME, settled: SETTLED, restarted: true }], async ({ page }) =>
      expect((await runEdit(page, 'X', 'edit')).engine).toEqual(COMBINED)
    ));

  test('without a frame sample fails instead of reporting an older one', () =>
    withEdits([{ frame: FRAME }, { frame: null }], async ({ page }) => {
      await runEdit(page, 'X', 'edit');
      await expect(runEdit(page, 'X', 'edit')).rejects.toThrow('the page condition never held');
      expect(samples()).toHaveLength(1);
    }));

  test.each([
    { settled: null },
    { settled: 'removed' },
    { settled: null, restarted: true },
    { settled: 'removed', restarted: true },
  ] as const)('whose background pass leaves no counters fails: %p', (pass) =>
    withEdits([{ frame: FRAME, ...pass }], ({ page }) =>
      expect(runEdit(page, 'X', 'edit')).rejects.toThrow(
        'the background pass left no work counters'
      )
    )
  );
});

describe('engine fields', () => {
  test('split into report stages and work counters without losing one', () => {
    const stages = summarizeEngineStages([FRAME]);
    expect([stages.layout.medianMs, stages.paint.medianMs, stages.selection.medianMs]).toEqual([
      11, 12, 13,
    ]);
    expect(Object.keys(stages).length + Object.keys(engineWork(FRAME)).length).toBe(
      Object.keys(FRAME).length
    );
  });

  test('that the benchmark does not know, or that are missing, stop the run', () => {
    const added = { ...FRAME, shapeMs: 5 } as EnginePerf;
    const { placed: _placed, ...rest } = FRAME;
    const removed = rest as EnginePerf;
    expect(() => engineWork(added)).toThrow('unclassified [shapeMs]');
    expect(() => engineWork(removed)).toThrow('missing [placed]');
    for (const bad of [added, removed]) {
      expect(() => withSettledWork(bad, null)).toThrow('engine fields do not match');
      expect(() => withSettledWork(FRAME, bad)).toThrow('engine fields do not match');
    }
  });
});

describe('the in-process page', () => {
  /** Everything the page replaces, plus what it adds to the document. */
  const state = () => ({
    descriptors: [
      ...['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
      ...['MutationObserver', '__EDIT_BROWSER_BENCH__', '__DOCX_EDITOR_E2E__'],
    ].map((key) => Object.getOwnPropertyDescriptor(window, key)),
    listen: Object.getOwnPropertyDescriptor(document, 'addEventListener'),
    children: document.body.childElementCount,
  });

  test.each(['normally', 'with an error in the body', 'with an error in a page task'])(
    'restores the environment when it ends %s',
    async (ending) => {
      const before = state();
      let reads = 0;
      let bench!: BenchPage;
      const run = withBenchPage(
        () => {},
        async (opened) => {
          bench = opened;
          bench.install(() => {
            reads += 1;
            return FRAME;
          });
          await installMeasurementProbe(bench.page, 0);
          setTimeout(() => (reads += 1), 1_000);
          if (ending.endsWith('body')) throw new Error('planted');
          if (ending.endsWith('task')) {
            const commit = () => {
              throw new Error('planted');
            };
            setTimeout(() => bench.withLateFrames(50, commit), 0);
            await bench.page.waitForFunction(() => false);
          }
        }
      );
      if (ending === 'normally') await run;
      else await expect(run).rejects.toThrow('planted');

      expect(state()).toEqual(before);
      // The probe's listeners and observer, and the queued task, are gone with the page.
      document.body.append(bench.host);
      bench.input('X');
      bench.host.toggleAttribute(PENDING);
      bench.host.toggleAttribute(PENDING);
      await new Promise((resolve) => setTimeout(resolve, 0));
      bench.host.remove();
      expect(reads).toBe(0);
    }
  );
});
