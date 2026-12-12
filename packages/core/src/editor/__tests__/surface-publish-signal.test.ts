import { describe, expect, test } from 'bun:test';
import type { PaginatedSurface, PaginatedSurfaceState } from '../paginated-surface-contract.ts';
import { createPublishSignal } from '../surface-publish-signal.ts';

const surface = {
  headerFooterState: () => null,
  drawingSelectionIntent: () => ({ kind: 'none' }),
  activeScope: () => ({ kind: 'body' }),
} as unknown as PaginatedSurface;

/** A surface with a footnote open, whose layout shows it with `mark` on the first page. */
function noteSurface(mark: string | null): PaginatedSurface {
  const layout = {
    pages: [
      {
        footnotes: { notes: [{ scopeId: 'footnote:9', mark }] },
      },
    ],
  };
  return {
    ...surface,
    activeScope: () => ({ kind: 'note', id: 'footnote:9' }),
    publishedLayout: () => layout,
  } as unknown as PaginatedSurface;
}

function state(pageCount: number): PaginatedSurfaceState {
  return {
    selection: null,
    pendingFormat: null,
    formatPainter: { mode: 'off', level: 'none' },
    collaborationStatus: 'inactive',
    pageCount,
  } as unknown as PaginatedSurfaceState;
}

describe('publish signal', () => {
  test('a publish that only moves the page count is reported', () => {
    const signal = createPublishSignal();
    signal.moved(state(3), surface);
    expect(signal.moved(state(30), surface)).toBe('layout');
  });

  test('a publish with the same page count stays quiet', () => {
    const signal = createPublishSignal();
    signal.moved(state(30), surface);
    expect(signal.moved(state(30), surface)).toBe('nothing');
  });

  test('a fresh surface is the baseline, so its own page count is not reported', () => {
    const signal = createPublishSignal();
    signal.adopt({ ...surface, state: () => state(12) } as unknown as PaginatedSurface);
    expect(signal.moved(state(12), surface)).toBe('nothing');
    expect(signal.moved(state(13), surface)).toBe('layout');
  });

  test('a publish that moves other state with the page count reports the state', () => {
    const signal = createPublishSignal();
    signal.moved(state(3), surface);
    const collaborating = { ...state(30), collaborationStatus: 'connected' };
    expect(signal.moved(collaborating as PaginatedSurfaceState, surface)).toBe('state');
  });

  test('a relayout that renumbers the open note is reported as a layout move', () => {
    // Numbering that restarts on each page (numRestart, ECMA-376 Part 1, 17.11.19) moves the
    // mark with pagination alone: no revision, no caret, the same page count.
    const signal = createPublishSignal();
    signal.moved(state(2), noteSurface('2'));
    expect(signal.moved(state(2), noteSurface('2'))).toBe('nothing');
    expect(signal.moved(state(2), noteSurface('1'))).toBe('layout');
    expect(signal.moved(state(2), noteSurface(null))).toBe('layout');
  });

  test('the body scope reads no mark', () => {
    const signal = createPublishSignal();
    signal.moved(state(2), surface);
    expect(signal.moved(state(2), surface)).toBe('nothing');
  });
});
