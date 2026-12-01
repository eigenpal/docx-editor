// The hover hint about opening a note from its reference.

import { expect, test } from 'bun:test';
import type { ViewScope } from '../../contracts/editor-scope.ts';
import { noteOpenHintShown } from '../note-reference-navigation.ts';

const BODY: ViewScope = { kind: 'body' };
const NOTE: ViewScope = { kind: 'note', id: 'footnote:1' };

test('the preview hint shows only where a double click opens the note', () => {
  expect(noteOpenHintShown('editing', BODY, 'footnote:1')).toBe(true);
  expect(noteOpenHintShown(undefined, { kind: 'note', id: 'footnote:2' }, 'footnote:1')).toBe(true);
  expect(noteOpenHintShown('viewing', BODY, 'footnote:1')).toBe(false);
  expect(noteOpenHintShown('editing', NOTE, 'footnote:1')).toBe(false);
});
