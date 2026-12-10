/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A border rule and the shading it borders share their edge on the paint grid.
import { describe, expect, test } from 'bun:test';
import type { LayoutBox, TableBorderStrokeRecord } from '@docx-editor.dev/core/layout';
import { rule, strokeRule } from '../src/border-rule.ts';
import { rect } from '../src/context.ts';

const PAGE = 842;

/** `[left, bottom, width, height]` of the first `re` operator in `ops`. */
function parse(ops: string): [number, number, number, number] {
  const match = /(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) re/.exec(ops);
  if (!match) throw new Error(`no rectangle in ${ops}`);
  const [, l, b, w, h] = match.map(Number);
  return [l!, b!, w!, h!];
}
const close = (a: number, b: number) => Math.abs(a - b) < 1e-6;
const top = (r: readonly number[]) => r[1]! + r[3]!;
const right = (r: readonly number[]) => r[0]! + r[2]!;

const fill = (box: LayoutBox) => parse(rect(box, 0, 0, PAGE, 'fill'));
/** A paragraph rule on `side`, as paint draws it. */
const paragraphRule = (box: LayoutBox, side: 'top' | 'bottom' | 'left' | 'right') =>
  parse(
    rule(
      box,
      '000000',
      'single',
      0,
      0,
      PAGE,
      side === 'bottom' || side === 'right' ? 'end' : 'start'
    )
  );
/** A solid table stroke in `cell`-local coordinates, as paint draws it. */
function cellStroke(
  cell: LayoutBox,
  side: TableBorderStrokeRecord['side'],
  local: LayoutBox
): [number, number, number, number] {
  const stroke: TableBorderStrokeRecord = {
    side,
    role: 'edge',
    color: '000000',
    cssStyle: 'solid',
    ...local,
  };
  return parse(strokeRule(stroke, cell.x, cell.y, PAGE, cell));
}

describe('paint grid edges', () => {
  test('a thin top rule and the shading under it share their top edge', () => {
    const cell = { x: 234, y: 20.05, width: 52.8, height: 15.7 };
    const rule = cellStroke(cell, 'top', { x: 0, y: 0, width: 52.8, height: 0.5 });
    expect(top(rule)).toBeCloseTo(top(fill(cell)), 6);
  });

  test('an inward bottom rule on a last table row ends where its shading ends', () => {
    const cell = { x: 234, y: 21, width: 52.8, height: 15.7 };
    const rule = cellStroke(cell, 'bottom', { x: 0, y: 15.7 - 1.5, width: 52.8, height: 1.5 });
    expect(rule[1]).toBeCloseTo(fill(cell)[1], 6);
    expect(rule[3]).toBeCloseTo(1.44, 6);
  });

  test("a paragraph's closing rule ends where its shading ends", () => {
    const box = { x: 72, y: 21, width: 451.3, height: 30.1 };
    const rule = paragraphRule({ ...box, y: box.y + box.height - 0.5, height: 0.5 }, 'bottom');
    expect(rule[1]).toBeCloseTo(fill(box)[1], 6);
  });

  test('a right rule meets the shading on its right edge', () => {
    const box = { x: 30.1, y: 40.05, width: 60.3, height: 20.33 };
    const inward = paragraphRule({ ...box, x: box.x + box.width - 0.5, width: 0.5 }, 'right');
    expect(right(inward)).toBeCloseTo(right(fill(box)), 6);
    const outward = cellStroke(box, 'right', { x: 60.3, y: 0, width: 0.5, height: 20.33 });
    expect(outward[0]).toBeCloseTo(right(fill(box)), 6);
  });

  test('a side rule runs from the top to the bottom of the shading', () => {
    const box = { x: 72, y: 21, width: 451.3, height: 30.09 };
    const side = paragraphRule({ ...box, width: 0.75 }, 'left');
    expect(top(side)).toBeCloseTo(top(fill(box)), 6);
    expect(side[1]).toBeCloseTo(fill(box)[1], 6);
    const closing = paragraphRule({ ...box, y: box.y + box.height - 0.75, height: 0.75 }, 'bottom');
    expect(side[1]).toBeCloseTo(closing[1], 6);
  });

  test('a rule keeps its floored thickness wherever it sits', () => {
    for (const y of [10, 10.07, 10.13, 10.21])
      for (const side of ['top', 'bottom', 'left', 'right'] as const) {
        const horizontal = side === 'top' || side === 'bottom';
        const box = horizontal
          ? { x: 0, y, width: 50, height: 0.5 }
          : { x: y, y: 0, width: 0.5, height: 50 };
        const r = paragraphRule(box, side);
        expect(close(horizontal ? r[3] : r[2], 0.48)).toBe(true);
      }
  });

  test('a horizontal rule runs its floored length from its rounded left edge', () => {
    const [l, , w] = paragraphRule({ x: 10.1, y: 20, width: 30.3, height: 0.5 }, 'top');
    expect(l).toBeCloseTo(10.08, 6);
    expect(w).toBeCloseTo(30.24, 6);
  });

  test('a mark keeps its origin on the grid', () => {
    // An underline is not a border: it keeps its rounded origin and floored extent.
    const [l, b, w, h] = parse(
      rect({ x: 10.1, y: 20.05, width: 30.3, height: 0.5 }, 0, 0, PAGE, true)
    );
    expect([l, b, w, h].map((v) => Number(v.toFixed(6)))).toEqual([10.08, 821.52, 30.24, 0.48]);
  });
});
