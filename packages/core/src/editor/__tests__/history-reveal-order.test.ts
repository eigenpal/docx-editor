// Undo and redo find the selection ends of a step without a scan of the paragraph order.
//
// Paragraphs are w:p (CT_P, ECMA-376 Part 1, 17.3.1.22). The order shares one position
// index with every reader (`indexPositions`). The history reveal must use that index, so a
// step near the end of a long story costs the same as a step near the start.

import { expect, test } from 'bun:test';
import { documentOrder, indexPositions } from '../../layout/document-order.ts';
import type { SemanticLayout } from '../../layout/semantic-records.ts';
import { docx, openLayout, paragraph } from './paginated-surface-fixtures.ts';
import { historySelectionIn, selectionStart } from '../surface-history-reveal.ts';

const SIZE = 1024;

/** An order whose element reads are counted after its position index exists. */
function watchedOrder(order = Array.from({ length: SIZE }, (_, index) => `p${index}`)): {
  order: string[];
  reads: () => number;
} {
  indexPositions(order);
  let reads = 0;
  order.forEach((value, index) => {
    Object.defineProperty(order, index, {
      configurable: true,
      enumerable: true,
      get() {
        reads += 1;
        return value;
      },
    });
  });
  return { order, reads: () => reads };
}

const at = (paragraphId: string, offset: number) => ({ paragraphId, offset });

// The local path never reads the layout. A read would throw here.
const noLayout = new Proxy({} as SemanticLayout, {
  get() {
    throw new Error('The local history path must not read the layout');
  },
});

test('selectionStart keeps the direction of the selection and reads no order element', () => {
  const { order, reads } = watchedOrder();
  const forward = { anchor: at('p1020', 2), head: at('p1022', 1) };
  const backward = { anchor: at('p1022', 1), head: at('p1020', 2) };
  expect(selectionStart(order, forward)).toBe(forward.anchor);
  expect(selectionStart(order, backward)).toBe(backward.head);
  // Both ends in one paragraph name one body block: the anchor, as before.
  const inside = { anchor: at('p1021', 5), head: at('p1021', 1) };
  expect(selectionStart(order, inside)).toBe(inside.anchor);
  // An end that is not in the story ranks first, as with indexOf.
  const outside = { anchor: at('p1021', 0), head: at('header-p', 0) };
  expect(selectionStart(order, outside)).toBe(outside.head);
  expect(reads()).toBe(0);
});

test('historySelectionIn restores a local mark near the end without an order scan', () => {
  const { order, reads } = watchedOrder();
  const current = { anchor: at('p0', 0), head: at('p0', 0) };
  const range = { paragraphId: 'p1022', start: 1, end: 4 };
  expect(historySelectionIn(noLayout, order, range, current, false)).toEqual({
    selection: { anchor: at('p1022', 1), head: at('p1022', 4) },
    inStory: true,
  });
  // A backward selection keeps its direction: the head stays before the anchor.
  const backward = { anchor: at('p1022', 3), head: at('p1019', 0) };
  const restored = historySelectionIn(noLayout, order, backward, current, false);
  expect(restored).toEqual({ selection: backward, inStory: true });
  expect(restored.selection).toBe(backward);
  expect(reads()).toBe(0);
});

// A peer can shorten a paragraph or remove one end. The history step must
// clamp offsets against the live text while reusing the positions it knows.
test('a shared history step checks changed and removed ends without scanning the order', () => {
  const { layout } = openLayout(docx(paragraph('Hello').repeat(128)));
  const ids = documentOrder(layout);
  const first = ids[0]!;
  const last = ids.at(-1)!;
  const previous = ids.at(-2)!;
  const { order, reads } = watchedOrder([...ids]);
  const current = { anchor: at(first, 0), head: at(first, 0) };
  const backward = { anchor: at(last, 12), head: at(previous, 3) };
  expect(historySelectionIn(layout, order, backward, current, true)).toEqual({
    selection: { anchor: at(last, 5), head: at(previous, 3) },
    inStory: true,
  });
  const partial = { ...backward, head: at('removed', 3) };
  expect(historySelectionIn(layout, order, partial, current, true)).toEqual({
    selection: { anchor: at(last, 5), head: at(first, 0) },
    inStory: true,
  });
  // Each call can read the fallback paragraph.
  expect(reads()).toBeLessThanOrEqual(2);
});
