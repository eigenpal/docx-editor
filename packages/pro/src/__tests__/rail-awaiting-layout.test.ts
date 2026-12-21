/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Which cards the review rail holds back while a progressive open lays out its pages, and the
// column the rest stack into. Cards stand for comments (comment, CT_Comment, ECMA-376 Part 1,
// 17.13.4.2) and insertions (ins, CT_RunTrackChange, 17.13.5.18).

import { describe, expect, test } from 'bun:test';
import {
  cardsAwaitingLayout,
  observeOpeningLayout,
  openingScroller,
  withoutAwaitingLayout,
} from '../review/rail-awaiting-layout.ts';
import { stackReviewColumn } from '../review/rail-stack.ts';

const entry = (key: string, anchorY: number | null, isActive = false) => ({
  key,
  anchorY,
  isActive,
});

describe('cardsAwaitingLayout', () => {
  test('holds back the unplaced run after the last placed card while opening', () => {
    const roots = [entry('cover', 10), entry('row-1', null), entry('row-2', null)];
    expect([...cardsAwaitingLayout(roots, true)]).toEqual(['row-1', 'row-2']);
  });

  test('holds back every card when only unplaced pages hold them', () => {
    const roots = [entry('row-1', null), entry('row-2', null)];
    expect([...cardsAwaitingLayout(roots, true)]).toEqual(['row-1', 'row-2']);
  });

  test('keeps an unplaced card before a placed one: its text has layout', () => {
    const roots = [entry('lost', null), entry('placed', 40), entry('late', null)];
    expect([...cardsAwaitingLayout(roots, true)]).toEqual(['late']);
  });

  test('keeps the active card, so the reader keeps the card they opened', () => {
    const roots = [entry('cover', 10), entry('row-1', null, true), entry('row-2', null)];
    expect([...cardsAwaitingLayout(roots, true)]).toEqual(['row-2']);
  });

  test('holds back nothing after the open, so unanchored cards show', () => {
    const roots = [entry('cover', 10), entry('lost', null)];
    expect(cardsAwaitingLayout(roots, false).size).toBe(0);
  });

  test('answers the same empty set and the same roots when nothing waits', () => {
    const roots = [entry('cover', 10), entry('row', 20)];
    const none = cardsAwaitingLayout(roots, true);
    expect(none).toBe(cardsAwaitingLayout([], false));
    expect(withoutAwaitingLayout(roots, none)).toBe(roots);
  });
});

describe('the column while opening', () => {
  const options = { expanded: true, draftAnchorY: null, heights: new Map(), gap: 8, scale: 1 };

  test('puts no waiting card at the top of the first page', () => {
    const roots = [entry('cover', 100), entry('row-1', null), entry('row-2', null)];
    const awaiting = cardsAwaitingLayout(roots, true);
    const column = stackReviewColumn(withoutAwaitingLayout(roots, awaiting), options);
    expect([...column.positions.keys()]).toEqual(['cover']);
    expect(column.positions.get('cover')).toBe(100);
  });

  test('stacks each card beside its anchor once its page has layout', () => {
    const roots = [entry('cover', 100), entry('row-1', 1200), entry('row-2', 1400)];
    const column = stackReviewColumn(
      withoutAwaitingLayout(roots, cardsAwaitingLayout(roots, true)),
      options
    );
    expect(column.positions.get('row-1')).toBe(1200);
    expect(column.positions.get('row-2')).toBe(1400);
  });
});

describe('observeOpeningLayout', () => {
  test('listens to its own viewport when two editors share a parent or one is hidden', async () => {
    const parent = document.createElement('div');
    const view = document.createElement('div');
    const other = document.createElement('div');
    const rail = document.createElement('div');
    const host = document.createElement('div');
    view.className = other.className = 'docx-editor__scroll-container';
    parent.append(view, other);
    view.append(rail, host);
    rail.style.display = 'none';
    expect(openingScroller(rail)).toBe(view);
    Object.defineProperty(rail, 'offsetParent', { value: parent });
    other.setAttribute('data-docx-opening-preview', '');
    const seen: boolean[] = [];
    const stop = observeOpeningLayout(openingScroller(rail)!, (opening) => seen.push(opening));
    try {
      host.setAttribute('data-docx-opening-preview', '');
      await Promise.resolve();
      host.removeAttribute('data-docx-opening-preview');
      await Promise.resolve();
      expect(seen).toEqual([false, true, false]);
    } finally {
      stop();
    }
  });

  test('reports the surface mark now and each time it changes', async () => {
    const scroller = document.createElement('div');
    const host = document.createElement('div');
    scroller.append(host);
    host.setAttribute('data-docx-opening-preview', '');
    const seen: boolean[] = [];
    const stop = observeOpeningLayout(scroller, (opening) => seen.push(opening));
    host.removeAttribute('data-docx-opening-preview');
    await Promise.resolve();
    host.setAttribute('data-docx-layout-pending', '');
    await Promise.resolve();
    stop();
    host.setAttribute('data-docx-opening-preview', '');
    await Promise.resolve();
    expect(seen).toEqual([true, false]);
  });
});
