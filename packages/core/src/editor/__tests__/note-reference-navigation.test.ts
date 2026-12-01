// The adapter half of opening a note from its number: taps, slow double clicks, and clicks
// from assistive technology.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import type { ViewScope } from '../../contracts/editor-scope.ts';
import { createNoteClickTracker, noteOpenHintShown } from '../note-reference-navigation.ts';

const BODY: ViewScope = { kind: 'body' };
const NOTE: ViewScope = { kind: 'note', id: 'footnote:1' };

function number(attribute: 'data-docx-note-ref' | 'data-docx-note-mark-back'): HTMLElement {
  const element = document.createElement('span');
  element.setAttribute(attribute, '');
  element.dataset.docxNoteScope = 'footnote:1';
  return element;
}

function pointerDown(target: Element, init: PointerEventInit = {}): PointerEvent {
  const event = new PointerEvent('pointerdown', {
    bubbles: true,
    button: 0,
    pointerType: 'mouse',
    ...init,
  });
  Object.defineProperty(event, 'target', { value: target });
  return event;
}

function mouse(type: 'click' | 'dblclick', target: Element, init: MouseEventInit = {}) {
  const event = new MouseEvent(type, { bubbles: true, ...init });
  Object.defineProperty(event, 'target', { value: target });
  return event;
}

// The engine captures the pointer on a press, so clicks arrive on the pages layer.
const pages = document.createElement('div');

/** A tracker over an editor state that the test sets. */
function trackerOf(state: { mode?: string; scope?: ViewScope } = {}) {
  return createNoteClickTracker({
    editingMode: () => state.mode ?? 'editing',
    activeScope: () => state.scope ?? BODY,
  });
}

test('a slow double click on a reference opens its note once', () => {
  const state: { scope: ViewScope } = { scope: BODY };
  const tracker = trackerOf(state);
  const ref = number('data-docx-note-ref');
  tracker.pointerDown(pointerDown(ref));
  expect(tracker.clickNavigation(mouse('click', pages, { detail: 1 }))).toBeNull();
  tracker.pointerDown(pointerDown(ref));
  const dblclick = mouse('dblclick', pages, { detail: 2 });
  expect(tracker.doubleClickNavigation(dblclick)).toEqual({
    kind: 'enter',
    scopeId: 'footnote:1',
  });
  // The engine took a fast double click already: the editor is in the note.
  state.scope = NOTE;
  expect(tracker.doubleClickNavigation(dblclick)).toBeNull();
});

test('a slow double click on the note mark returns to the body once', () => {
  const state: { scope: ViewScope } = { scope: NOTE };
  const tracker = trackerOf(state);
  const mark = number('data-docx-note-mark-back');
  tracker.pointerDown(pointerDown(mark));
  tracker.pointerDown(pointerDown(mark));
  const dblclick = mouse('dblclick', pages, { detail: 2 });
  expect(tracker.doubleClickNavigation(dblclick)).toEqual({ kind: 'exit' });
  state.scope = BODY;
  expect(tracker.doubleClickNavigation(dblclick)).toBeNull();
});

test('a double click whose presses were not both on one number does not navigate', () => {
  const tracker = trackerOf();
  tracker.pointerDown(pointerDown(document.createElement('span')));
  tracker.pointerDown(pointerDown(number('data-docx-note-ref')));
  expect(tracker.doubleClickNavigation(mouse('dblclick', pages))).toBeNull();
});

test('a Shift double click, or one after a secondary press, does not navigate', () => {
  const tracker = trackerOf();
  const ref = number('data-docx-note-ref');
  tracker.pointerDown(pointerDown(ref));
  tracker.pointerDown(pointerDown(ref, { shiftKey: true }));
  expect(tracker.doubleClickNavigation(mouse('dblclick', pages, { shiftKey: true }))).toBeNull();
  tracker.pointerDown(pointerDown(ref, { button: 2 }));
  tracker.pointerDown(pointerDown(ref));
  expect(tracker.doubleClickNavigation(mouse('dblclick', pages))).toBeNull();
});

test('a tap and a click without a press navigate at once; a mouse click does not', () => {
  const tracker = trackerOf();
  const ref = number('data-docx-note-ref');
  expect(tracker.clickNavigation(mouse('click', ref, { detail: 0 }))).toEqual({
    kind: 'enter',
    scopeId: 'footnote:1',
  });
  tracker.pointerDown(pointerDown(ref, { pointerType: 'touch' }));
  expect(tracker.clickNavigation(mouse('click', ref, { detail: 1 }))).toEqual({
    kind: 'enter',
    scopeId: 'footnote:1',
  });
  // A double tap navigated on its first click already.
  expect(tracker.doubleClickNavigation(mouse('dblclick', ref))).toBeNull();
  tracker.pointerDown(pointerDown(ref));
  expect(tracker.clickNavigation(mouse('click', ref, { detail: 1 }))).toBeNull();
});

test('a Control press on Apple platforms is a context click, not the first press of a pair', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis.navigator, 'platform');
  Object.defineProperty(globalThis.navigator, 'platform', {
    configurable: true,
    value: 'MacIntel',
  });
  try {
    const tracker = trackerOf();
    const ref = number('data-docx-note-ref');
    tracker.pointerDown(pointerDown(ref, { ctrlKey: true }));
    tracker.pointerDown(pointerDown(ref));
    expect(tracker.doubleClickNavigation(mouse('dblclick', pages))).toBeNull();
  } finally {
    if (original) Object.defineProperty(globalThis.navigator, 'platform', original);
    else delete (globalThis.navigator as { platform?: string }).platform;
  }
});

test('viewing mode opens no note: a tap, a click without a press, or a double click', () => {
  const tracker = trackerOf({ mode: 'viewing' });
  const ref = number('data-docx-note-ref');
  expect(tracker.clickNavigation(mouse('click', ref, { detail: 0 }))).toBeNull();
  tracker.pointerDown(pointerDown(ref, { pointerType: 'touch' }));
  expect(tracker.clickNavigation(mouse('click', ref, { detail: 1 }))).toBeNull();
  tracker.pointerDown(pointerDown(ref));
  tracker.pointerDown(pointerDown(ref));
  expect(tracker.doubleClickNavigation(mouse('dblclick', pages, { detail: 2 }))).toBeNull();
});

test('a tap, a click without a press, or a double click on the open note reference does nothing', () => {
  const tracker = trackerOf({ scope: NOTE });
  const ref = number('data-docx-note-ref');
  expect(tracker.clickNavigation(mouse('click', ref, { detail: 0 }))).toBeNull();
  tracker.pointerDown(pointerDown(ref, { pointerType: 'touch' }));
  expect(tracker.clickNavigation(mouse('click', ref, { detail: 1 }))).toBeNull();
  tracker.pointerDown(pointerDown(ref));
  tracker.pointerDown(pointerDown(ref));
  expect(tracker.doubleClickNavigation(mouse('dblclick', pages, { detail: 2 }))).toBeNull();
});

test('the preview hint shows only where a double click opens the note', () => {
  expect(noteOpenHintShown('editing', BODY, 'footnote:1')).toBe(true);
  expect(noteOpenHintShown(undefined, { kind: 'note', id: 'footnote:2' }, 'footnote:1')).toBe(true);
  expect(noteOpenHintShown('viewing', BODY, 'footnote:1')).toBe(false);
  expect(noteOpenHintShown('editing', NOTE, 'footnote:1')).toBe(false);
});
