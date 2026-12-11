/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A legacy FORMCHECKBOX (ECMA-376 Part 1 §17.16.5.20) paints as a square box of its size in the
// middle of its advance, with an X when it is checked (§17.16.8).
import { expect, test } from 'bun:test';
import type { SemanticSpanVisit } from '@docx-editor.dev/core/layout';
import { legacyCheckboxOperators } from '../src/legacy-checkbox.ts';

function visit(checked: boolean | undefined): SemanticSpanVisit {
  return {
    span: {
      text: '☐',
      box: { x: 10, y: 20, width: 12.65, height: 12.65 },
      style: { fontSizePt: 11, color: null },
      ...(checked === undefined ? {} : { fieldAtom: { formControl: { kind: 'checkbox', checked } } }),
    },
    storyOrigin: { x: 72, y: 72 },
    page: { box: { x: 0, y: 0 } },
    paragraph: { shading: null },
  } as unknown as SemanticSpanVisit;
}

/** The numbers of the `re` operator: left, bottom, width, height. */
function square(ops: string): number[] {
  const match = /([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) re S/.exec(ops);
  return match!.slice(1).map(Number);
}

test('an unchecked box is one em square in the middle of its advance', () => {
  const ops = legacyCheckboxOperators(visit(false), 792)!;
  const [left, bottom, width, height] = square(ops);
  const border = 11 * 0.0625;
  expect(width).toBeCloseTo(11 - border, 2);
  expect(height).toBeCloseTo(11 - border, 2);
  // Centered at x 72 + 10 + 6.325 and y 792 - (72 + 20 + 6.325).
  expect(left! + width! / 2).toBeCloseTo(88.325, 2);
  expect(bottom! + height! / 2).toBeCloseTo(693.675, 2);
  expect(ops).not.toContain(' m ');
});

test('a checked box adds an X', () => {
  const ops = legacyCheckboxOperators(visit(true), 792)!;
  expect(ops.match(/ m /g)?.length).toBe(2);
});

test('other spans paint as text', () => {
  expect(legacyCheckboxOperators(visit(undefined), 792)).toBeUndefined();
});
