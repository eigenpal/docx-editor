// The double-press rule for painted note numbers.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { createNotePressTracker } from '../surface-pointer-note-press.ts';

function number(
  attribute: 'data-docx-note-ref' | 'data-docx-note-mark-back',
  scope = 'footnote:1'
): HTMLElement {
  const element = document.createElement('span');
  element.setAttribute(attribute, '');
  element.dataset.docxNoteScope = scope;
  return element;
}

const at = (target: Element, clicks: number, shiftKey = false) => ({
  target,
  clicks: () => clicks,
  shiftKey,
});

test('a double press on one reference opens its note, and the rest of the run is swallowed', () => {
  const tracker = createNotePressTracker();
  const ref = number('data-docx-note-ref');
  expect(tracker.press(at(ref, 1))).toBeNull();
  expect(tracker.press(at(ref, 2))).toEqual({ kind: 'enter', scopeId: 'footnote:1' });
  expect(tracker.press(at(ref, 3))).toEqual({ kind: 'swallow' });
  expect(tracker.press(at(ref, 4))).toEqual({ kind: 'swallow' });
  // A new click run starts over: one press is a caret placement again.
  expect(tracker.press(at(ref, 1))).toBeNull();
});

test('a double press on the note mark returns to the body', () => {
  const tracker = createNotePressTracker();
  const mark = number('data-docx-note-mark-back');
  expect(tracker.press(at(mark, 1))).toBeNull();
  expect(tracker.press(at(mark, 2))).toEqual({ kind: 'exit' });
});

test('a press beside the number, then one on it, does not navigate', () => {
  const tracker = createNotePressTracker();
  expect(tracker.press(at(document.createElement('span'), 1))).toBeNull();
  expect(tracker.press(at(number('data-docx-note-ref'), 2))).toBeNull();
});

test('a press on one reference, then on another, does not navigate', () => {
  const tracker = createNotePressTracker();
  expect(tracker.press(at(number('data-docx-note-ref', 'footnote:1'), 1))).toBeNull();
  expect(tracker.press(at(number('data-docx-note-ref', 'footnote:2'), 2))).toBeNull();
});

test('a Shift press never navigates', () => {
  const tracker = createNotePressTracker();
  const ref = number('data-docx-note-ref');
  expect(tracker.press(at(ref, 1))).toBeNull();
  expect(tracker.press(at(ref, 2, true))).toBeNull();
});

test('reset forgets the first press of a pair', () => {
  const tracker = createNotePressTracker();
  const ref = number('data-docx-note-ref');
  expect(tracker.press(at(ref, 1))).toBeNull();
  tracker.reset();
  expect(tracker.press(at(ref, 2))).toBeNull();
});
