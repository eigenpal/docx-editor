// A round of the footnote reserve search ends at a page (`note-round-page-stop.ts`). The first
// round, and each round of a section that cannot end at a page, lays out the blocks before a
// limit on a grid instead. A pass that keeps state for a later pass uses a step of about a
// quarter of the limit. A byte export runs one pass and keeps the finest step, so each round
// places fewer blocks past its target. The rounds start at each `w:footnoteReference`
// (CT_FtnEdnRef, ECMA-376 Part 1, 17.11.14).

import { describe, expect, test } from 'bun:test';
import { openDocumentForExport } from '../../export/export-session.ts';
import { longFootnoteDocx } from '../../export/__tests__/footnote-export-docx-fixture.ts';
import { bodyLinePlacementTestRecorder } from '../body-line-placement.ts';
import { onLimitGrid } from '../note-reserve-search.ts';

describe('the block limit grid of the footnote reserve search', () => {
  test('the coarse grid grows its step with the limit', () => {
    // Up to 8 steps of 64 the step stays 64; then it doubles until 8 steps pass the limit.
    expect(onLimitGrid(100, 10_000, false)).toBe(128);
    expect(onLimitGrid(511, 10_000, false)).toBe(512);
    expect(onLimitGrid(512, 10_000, false)).toBe(512);
    expect(onLimitGrid(513, 10_000, false)).toBe(640);
    expect(onLimitGrid(1030, 10_000, false)).toBe(1280);
    expect(onLimitGrid(5000, 100_000, false)).toBe(5120);
  });

  test('the fixed grid keeps a step of 64 blocks', () => {
    expect(onLimitGrid(100, 10_000, true)).toBe(128);
    expect(onLimitGrid(513, 10_000, true)).toBe(576);
    expect(onLimitGrid(1030, 10_000, true)).toBe(1088);
    expect(onLimitGrid(5000, 100_000, true)).toBe(5056);
  });

  test('small limits, exact multiples, and the block count', () => {
    for (const fixed of [false, true]) {
      expect(onLimitGrid(0, 10_000, fixed)).toBe(0);
      expect(onLimitGrid(1, 10_000, fixed)).toBe(64);
      expect(onLimitGrid(64, 10_000, fixed)).toBe(64);
      expect(onLimitGrid(65, 10_000, fixed)).toBe(128);
      // The grid never passes the number of blocks.
      expect(onLimitGrid(1, 10, fixed)).toBe(10);
      expect(onLimitGrid(1090, 1100, fixed)).toBe(1100);
      expect(onLimitGrid(2000, 1100, fixed)).toBe(1100);
    }
    // The default is the coarse grid.
    expect(onLimitGrid(1030, 10_000)).toBe(1280);
  });

  test('a byte export places fewer body lines than a cut of the blocks would', async () => {
    // 1100 body blocks: past 512 blocks the coarse step is 128 or more. On this document the
    // coarse grid places about 14.6 lines for each line on the pages, the fixed step about
    // 12.5, and rounds that end at a page about 10.5. The counts are deterministic.
    const opened = openDocumentForExport(longFootnoteDocx(1100, 4, 5));
    if (!opened.ok) throw new Error(String(opened.reason));
    const recorder = bodyLinePlacementTestRecorder();
    try {
      const layout = await opened.session.layout();
      let lines = 0;
      for (const page of layout.pages) {
        for (const fragment of page.fragments) {
          if (fragment.kind === 'paragraph') lines += fragment.lines.length;
        }
      }
      expect(lines).toBeGreaterThan(3000);
      expect(recorder.placed).toBeLessThanOrEqual(11 * lines);
    } finally {
      recorder.dispose();
      opened.session.dispose();
    }
  });
});
