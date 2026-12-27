import { expect, test } from 'bun:test';
import { documentOrder } from '../../packages/core/src/layout/document-order.ts';
import { monitorPages } from './action-gesture-pages.ts';
import {
  HISTORY_CASES,
  verifyHistoryRange,
  type HistoryCase,
  type HistoryStep,
  type PageReads,
  type StepReads,
} from './action-history-range.ts';

const lookups = () => {
  const { get, has, set } = WeakMap.prototype;
  return { get, has, set };
};

/**
 * Run all four steps with one extra scan each. The limits are the measured reads, so a control
 * stays valid when the engine reads less, also when it reads less on only some pages.
 */
async function expectFailures(
  name: HistoryCase,
  clean: PageReads[],
  extra: (reads: StepReads, step: HistoryStep) => void,
  failures: (limit: PageReads, step: HistoryStep) => string[]
) {
  const native = lookups();
  const failed: string[] = [];
  await verifyHistoryRange(name, (step) => {
    const limit = clean[step.index]!;
    const seen: StepReads[] = [];
    let message = '';
    try {
      step.run(limit, (reads) => {
        seen.push(reads);
        extra(reads, step);
      });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toStartWith(`Unexpected work during ${step.label} (${step.pageCount} pages)`);
    for (const failure of failures(limit, step)) expect(message).toContain(failure);
    // The failure must not leave a counter behind.
    expect(lookups()).toEqual(native);
    expect(seen).toHaveLength(1);
    // Get the orders after the step. Inside it, the first call builds an order and reads each page.
    for (const { old, next, model } of seen)
      for (const array of [old.pages, next.pages, documentOrder(next), model()])
        expect(Object.getOwnPropertyDescriptor(array, 0)).toHaveProperty('value');
    failed.push(step.label);
    return limit;
  });
  // Each step ran and failed. Its selection, document, alignment, and view checks passed.
  expect(new Set(failed).size).toBe(4);
}

for (const name of HISTORY_CASES) {
  test(`each Undo and Redo fails on one more scan: ${name}`, async () => {
    const clean = await verifyHistoryRange(name);
    for (const layout of ['old', 'next'] as const)
      await expectFailures(
        name,
        clean,
        (reads) => {
          for (const page of reads[layout].pages) void page;
        },
        ({ target, total }, { pageCount }) => [
          `page[${pageCount - 1}] = ${target + 1} (limit ${target})`,
          `otherReads = ${total + pageCount - 1} (limit ${total})`,
        ]
      );
    await expectFailures(
      name,
      clean,
      ({ next, model }) => [documentOrder(next)[0], model()[0]],
      () => ['displayIds = 1 (limit 0)', 'modelIds = 1 (limit 0)']
    );
    // Nothing remains from the extra scans.
    expect(
      await verifyHistoryRange(name, ({ index, run }) => run(clean[index]!)),
      'reads after the controls'
    ).toEqual(clean);
  });

  test(`one more read of any single page fails: ${name}`, async () => {
    const clean = await verifyHistoryRange(name);
    const covered = new Set<number>();
    let pageCount = 1;
    // Each step reads another page of the new layout. Repeat the steps until every page had its turn.
    for (let turn = 0; covered.size < pageCount; turn += 4)
      await expectFailures(
        name,
        clean,
        ({ next }, step) => {
          pageCount = step.pageCount;
          const page = (turn + step.index) % pageCount;
          void next.pages[page];
          covered.add(page);
        },
        ({ target, total }, step) =>
          (turn + step.index) % step.pageCount === step.pageCount - 1
            ? [`page[${step.pageCount - 1}] = ${target + 1} (limit ${target})`]
            : [`otherReads = ${total + 1} (limit ${total})`]
      );
  });
}

// The saved document is correct in both cases. Only the painted line is wrong.
for (const [painted, faulty] of [
  ['left after Redo', 1],
  ['still centered after Undo', 2],
] as const)
  test(`the check fails when a line is ${painted}`, async () => {
    let stale = '';
    const check = verifyHistoryRange('2', ({ index, limit, run, painted: lines }) => {
      const before = lines()[0]!.style.left;
      const count = run(limit);
      const line = lines()[0]!;
      if (index === faulty) {
        expect(line.style.left).not.toBe(before);
        line.style.left = stale = before;
      }
      return count;
    });
    await expect(check).rejects.toThrow('painted alignment on the last page');
    expect(stale).not.toBe('');
  });

test('the page monitor counts the order of an earlier tree, but no other array of that tree', () => {
  const [before, after] = [{}, {}];
  let root = before;
  const orders = new WeakMap([before, after].map((tree) => [tree, ['a', 'b']]));
  const others = new WeakMap([before, after].map((tree) => [tree, ['x']]));
  const [pages, display]: [number[], string[]] = [[1, 2], []];
  const layout = { pages, revision: 1 };
  const model = () => orders.get(root)!;
  function step(read: () => unknown, earlier?: string[][]) {
    root = before;
    const published = {
      layout: () => layout,
      display: () => display,
      model,
      modelKey: () => root,
      earlier,
    };
    const watch = monitorPages('gesture-witness', pages, display, model(), published);
    try {
      return watch.measure('return to a tree', {}, () => {
        root = after;
        read();
      }).ids.modelIds;
    } finally {
      watch.close();
      for (const tree of [before, after])
        expect(Object.getOwnPropertyDescriptor(orders.get(tree)!, 1)).toHaveProperty('value', 'b');
    }
  }
  const earlier = [orders.get(after)!];
  expect(step(model, earlier)).toBe(0);
  expect(step(() => others.get(root)![0], earlier)).toBe(0);
  expect(() => step(() => model()[1], earlier)).toThrow('modelIds = 1 (limit 0)');
  // Without the earlier order, the monitor would miss the read, so it fails the step.
  expect(() => step(() => model()[1])).toThrow(
    'The step cached a model paragraph order that the monitor did not watch.'
  );
});
