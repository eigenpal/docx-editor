// The hover hint about opening a note from its reference.

import { expect, test } from 'bun:test';
import { noteOpenHintShown } from '../note-reference-navigation.ts';

test('the preview hint shows only where a double click opens the note', () => {
  expect(noteOpenHintShown(false, null, 'footnote:1')).toBe(true);
  expect(noteOpenHintShown(false, 'footnote:2', 'footnote:1')).toBe(true);
  expect(noteOpenHintShown(true, null, 'footnote:1')).toBe(false);
  expect(noteOpenHintShown(false, 'footnote:1', 'footnote:1')).toBe(false);
});
