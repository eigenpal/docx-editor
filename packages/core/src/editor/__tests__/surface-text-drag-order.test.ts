// Whether a press lands inside the selection (`surface-text-drag.ts`), and how much of
// the paragraph order the check reads. Each w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) is one
// id in the order.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { documentOrder } from '../../layout/document-order.ts';
import type { SemanticPosition } from '../../layout/semantic-interaction.ts';
import { strictlyInsideSelection } from '../surface-text-drag.ts';
import {
  clientOf,
  mount,
  move,
  offsets,
  paragraph,
  press,
  release,
  type Mounted,
} from './surface-pointer-harness.ts';

/** Count each read of a position of `order`, and each call of its own scans. */
function countReads(order: string[]) {
  const counts = { entries: 0, scans: 0 };
  const descriptors = order.map((_, i) => Object.getOwnPropertyDescriptor(order, i)!);
  descriptors.forEach((d, i) =>
    Object.defineProperty(order, i, {
      configurable: true,
      enumerable: true,
      get() {
        counts.entries++;
        return d.value;
      },
    })
  );
  for (const scan of ['indexOf', 'includes', 'findIndex'] as const) {
    const original = Array.prototype[scan] as (...args: unknown[]) => unknown;
    Object.defineProperty(order, scan, {
      configurable: true,
      value(...args: unknown[]) {
        counts.scans++;
        return original.apply(this, args);
      },
    });
  }
  const restore = () => {
    descriptors.forEach((d, i) => Object.defineProperty(order, i, d));
    for (const scan of ['indexOf', 'includes', 'findIndex']) delete (order as never)[scan];
  };
  return { counts, restore };
}

const at = (paragraphId: string, offset: number): SemanticPosition => ({ paragraphId, offset });

describe('strictlyInsideSelection', () => {
  const ids = Array.from({ length: 300 }, (_, i) => `p${i}`);

  function check(
    anchor: SemanticPosition,
    head: SemanticPosition,
    position: SemanticPosition
  ): { inside: boolean; orderCalls: number; entries: number; scans: number } {
    const order = [...ids];
    let orderCalls = 0;
    // The first use builds the order's shared position index, as a published order has.
    strictlyInsideSelection(() => order, { anchor: at('p0', 0), head: at('p1', 0) }, at('p0', 1));
    const { counts, restore } = countReads(order);
    try {
      const inside = strictlyInsideSelection(
        () => (orderCalls++, order),
        { anchor, head },
        position
      );
      return { inside, orderCalls, ...counts };
    } finally {
      restore();
    }
  }

  test('a collapsed selection has no inside and reads no order', () => {
    for (const position of [at('p250', 3), at('p250', 4), at('p9', 0), at('missing', 3)]) {
      const result = check(at('p250', 3), at('p250', 3), position);
      expect(result).toEqual({ inside: false, orderCalls: 0, entries: 0, scans: 0 });
    }
  });

  test('an invalid offset does not start a drag', () => {
    const start = at('p250', 2);
    const end = at('p250', 6);
    const invalid = at('p250', Number.NaN);
    expect(check(start, end, invalid).inside).toBe(false);
    expect(check(invalid, end, at('p250', 4)).inside).toBe(false);
    expect(check(start, invalid, at('p250', 4)).inside).toBe(false);
  });

  test('a selection in one paragraph reads no order unless the press is inside', () => {
    // Forward and reversed ends give the same answers.
    for (const [anchor, head] of [
      [at('p250', 2), at('p250', 6)],
      [at('p250', 6), at('p250', 2)],
    ] as const) {
      for (const offset of [0, 2, 6, 7])
        expect(check(anchor, head, at('p250', offset))).toEqual({
          inside: false,
          orderCalls: 0,
          entries: 0,
          scans: 0,
        });
      expect(check(anchor, head, at('p251', 4)).orderCalls).toBe(0);
      expect(check(anchor, head, at('p251', 4)).inside).toBe(false);
      for (const offset of [3, 5])
        expect(check(anchor, head, at('p250', offset))).toEqual({
          inside: true,
          orderCalls: 1,
          entries: 0,
          scans: 0,
        });
    }
  });

  test('a paragraph that is not in the order is outside', () => {
    expect(check(at('gone', 2), at('gone', 6), at('gone', 4)).inside).toBe(false);
    expect(check(at('gone', 2), at('p10', 6), at('p5', 4)).inside).toBe(false);
    expect(check(at('p1', 2), at('gone', 6), at('p5', 4)).inside).toBe(false);
    expect(check(at('p1', 2), at('p10', 6), at('gone', 4)).inside).toBe(false);
  });

  test('a selection across paragraphs compares by order in either direction without a scan', () => {
    for (const [anchor, head] of [
      [at('p100', 5), at('p200', 3)],
      [at('p200', 3), at('p100', 5)],
    ] as const) {
      const cases: [SemanticPosition, boolean][] = [
        [at('p100', 4), false],
        [at('p100', 5), false],
        [at('p100', 6), true],
        [at('p150', 0), true],
        [at('p200', 2), true],
        [at('p200', 3), false],
        [at('p200', 4), false],
        [at('p99', 9), false],
        [at('p201', 0), false],
      ];
      for (const [position, inside] of cases) {
        const result = check(anchor, head, position);
        expect([position, result.inside]).toEqual([position, inside]);
        expect(result).toMatchObject({ orderCalls: 1, entries: 0, scans: 0 });
      }
    }
  });
});

describe('a press on a long document', () => {
  const mounted: Mounted[] = [];
  afterEach(() => {
    for (const m of mounted.splice(0)) {
      m.surface.destroy();
      m.container.remove();
    }
    document.getSelection()?.removeAllRanges();
  });

  function open(): Mounted {
    const body = Array.from({ length: 60 }, (_, i) => paragraph(`alpha beta gamma ${i}`)).join('');
    const m = mount(body);
    mounted.push(m);
    return m;
  }

  /** A point on paragraph `index` at the first x whose caret offset reaches `offset`. */
  function pointOf(m: Mounted, index: number, offset: number): { x: number; y: number } {
    const id = m.surface.session.paragraphIds()[index];
    for (let y = 0; y < 900; y += 1) {
      const row = m.surface.pointAt(clientOf(2, y).clientX, clientOf(2, y).clientY);
      if (row?.hit.position.paragraphId !== id) continue;
      for (let x = 0; x < 600; x += 0.5) {
        const { clientX, clientY } = clientOf(x, y + 2);
        const hit = m.surface.pointAt(clientX, clientY);
        if (hit && hit.hit.position.offset >= offset) return { x, y: y + 2 };
      }
    }
    throw new Error(`no point for paragraph ${index} offset ${offset}`);
  }

  /** The press, with every read of the published body order counted. */
  function measuredPress(m: Mounted, point: { x: number; y: number }) {
    const order = documentOrder(m.surface.layout());
    const { counts, restore } = countReads(order);
    try {
      press(m, point.x, point.y);
    } finally {
      restore();
    }
    return counts;
  }

  test('a press with a collapsed selection reads no order and places the caret', () => {
    const m = open();
    const ids = m.surface.session.paragraphIds();
    m.surface.setSelection({ anchor: at(ids[3]!, 2), head: at(ids[3]!, 2) });
    const point = pointOf(m, 20, 6);
    expect(measuredPress(m, point)).toEqual({ entries: 0, scans: 0 });
    release(point.x, point.y);
    expect(m.surface.state().selection.head.paragraphId).toBe(ids[20]!);
    expect(offsets(m.surface)).toEqual([6, 6]);
  });

  test('a press inside a selection in one paragraph starts a drag without a scan', () => {
    const m = open();
    const ids = m.surface.session.paragraphIds();
    m.surface.setSelection({ anchor: at(ids[20]!, 16), head: at(ids[20]!, 0) });
    const point = pointOf(m, 20, 3);
    expect(measuredPress(m, point)).toEqual({ entries: 0, scans: 0 });
    move(point.x + 10, point.y);
    expect(m.pages.dataset.docxTextDrag).toBe('move');
  });

  test('a press inside a reversed selection across paragraphs starts a drag without a scan', () => {
    const m = open();
    const ids = m.surface.session.paragraphIds();
    m.surface.setSelection({ anchor: at(ids[22]!, 4), head: at(ids[18]!, 4) });
    const point = pointOf(m, 20, 3);
    expect(measuredPress(m, point)).toEqual({ entries: 0, scans: 0 });
    move(point.x + 10, point.y);
    expect(m.pages.dataset.docxTextDrag).toBe('move');
  });

  test('a press after a reversed selection across paragraphs starts a new selection', () => {
    const m = open();
    const ids = m.surface.session.paragraphIds();
    m.surface.setSelection({ anchor: at(ids[22]!, 4), head: at(ids[18]!, 4) });
    const point = pointOf(m, 22, 8);
    expect(measuredPress(m, point)).toEqual({ entries: 0, scans: 0 });
    release(point.x, point.y);
    expect(m.pages.dataset.docxTextDrag).toBeUndefined();
    expect(m.surface.state().selection.head.paragraphId).toBe(ids[22]!);
    expect(offsets(m.surface)).toEqual([8, 8]);
  });
});
