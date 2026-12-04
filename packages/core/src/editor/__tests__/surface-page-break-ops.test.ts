// The ops of an inserted page break: one `insertPageBreak` with `ownParagraph`, which puts the
// break in a paragraph of its own (#2403). The fallback transaction drops only the caret
// formatting.

import { describe, expect, test } from 'bun:test';
import type { TreeDocOp } from '@docx-editor.dev/core/store';
import { pageBreakOps } from '../surface-page-break-ops.ts';

const start = { paragraphId: 'p1', offset: 5 };
const deletion: TreeDocOp[] = [{ op: 'deleteText', paragraphId: 'p1', start: 5, end: 9 }];
const bold = [{ localName: 'b' }];

describe('pageBreakOps', () => {
  test('deletes the selection, then breaks in a paragraph of its own with the caret formatting', () => {
    const { withFace, withoutFace } = pageBreakOps(deletion, start, { markProperties: bold });
    expect(withFace).toEqual([
      ...deletion,
      {
        op: 'insertPageBreak',
        paragraphId: 'p1',
        offset: 5,
        ownParagraph: true,
        runProperties: bold,
      },
    ]);
    expect(withoutFace).toEqual([
      ...deletion,
      { op: 'insertPageBreak', paragraphId: 'p1', offset: 5, ownParagraph: true },
    ]);
  });

  test('writes no run properties when the caret has no formatting', () => {
    const { withFace } = pageBreakOps([], start, { markProperties: [] });
    expect(withFace).toEqual([
      { op: 'insertPageBreak', paragraphId: 'p1', offset: 5, ownParagraph: true },
    ]);
  });
});
