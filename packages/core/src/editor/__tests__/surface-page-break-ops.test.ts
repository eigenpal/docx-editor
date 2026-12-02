// The ops of an inserted page break: the split at the caret, then the break at the end of the
// head paragraph (#2286). The fallback transaction drops only the mark write.

import { describe, expect, test } from 'bun:test';
import type { TreeDocOp } from '@docx-editor.dev/core/store';
import { pageBreakOps } from '../surface-page-break-ops.ts';

const start = { paragraphId: 'p1', offset: 5 };
const deletion: TreeDocOp[] = [{ op: 'deleteText', paragraphId: 'p1', start: 5, end: 9 }];
const mark: TreeDocOp = { op: 'setParagraphMarkProperties', paragraphId: 'p1', properties: [] };

describe('pageBreakOps', () => {
  test('splits at the caret, then closes the head with the break', () => {
    const { withFace, withoutFace } = pageBreakOps(deletion, start, undefined, {
      markOps: [mark],
      tailStyleId: 'Normal',
    });
    expect(withFace.map((op) => op.op)).toEqual([
      'deleteText',
      'setParagraphMarkProperties',
      'splitParagraph',
      'insertPageBreak',
    ]);
    expect(withFace[2]).toEqual({
      op: 'splitParagraph',
      paragraphId: 'p1',
      offset: 5,
      tailStyleId: 'Normal',
    });
    expect(withoutFace.map((op) => op.op)).toEqual([
      'deleteText',
      'splitParagraph',
      'insertPageBreak',
    ]);
  });

  test('keeps the prompt bias on the break and clones the style without a face', () => {
    const { withFace } = pageBreakOps([], start, 'left', undefined);
    expect(withFace).toEqual([
      { op: 'splitParagraph', paragraphId: 'p1', offset: 5 },
      { op: 'insertPageBreak', paragraphId: 'p1', offset: 5, bias: 'left' },
    ]);
  });
});
