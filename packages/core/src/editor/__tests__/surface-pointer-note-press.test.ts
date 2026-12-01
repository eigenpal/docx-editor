// The double-press rule for painted note numbers.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { createNotePressTracker } from '../surface-pointer-note-press.ts';

function number(attribute: 'data-docx-note-ref' | 'data-docx-note-mark-back'): HTMLElement {
  const element = document.createElement('span');
  element.setAttribute(attribute, '');
  element.dataset.docxNoteScope = 'footnote:1';
  return element;
}

test('a double press on one reference opens its note, and a third press does not', () => {
  const track = createNotePressTracker();
  const ref = number('data-docx-note-ref');
  expect(track(ref, () => 1)).toBeNull();
  expect(track(ref, () => 2)).toEqual({ kind: 'enter', scopeId: 'footnote:1' });
  expect(track(ref, () => 3)).toBeNull();
});

test('a double press on the note mark returns to the body', () => {
  const track = createNotePressTracker();
  const mark = number('data-docx-note-mark-back');
  expect(track(mark, () => 1)).toBeNull();
  expect(track(mark, () => 2)).toEqual({ kind: 'exit' });
});

test('a press beside the number, then one on it, does not navigate', () => {
  const track = createNotePressTracker();
  expect(track(document.createElement('span'), () => 1)).toBeNull();
  expect(track(number('data-docx-note-ref'), () => 2)).toBeNull();
});
