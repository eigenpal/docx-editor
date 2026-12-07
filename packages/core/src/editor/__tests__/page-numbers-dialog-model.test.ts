// The Page Numbers dialog model: the draft it seeds from `snapshot().pageSetup`, and the
// `setPageNumbering` command its Apply sends (`w:pgNumType`, ECMA-376 §17.6.12).

import { expect, test } from 'bun:test';
import { pageNumbersDialogCommand, pageNumbersDialogDraft } from '../page-numbers-dialog-model.ts';

test('a section with no authored format reads as decimal, continuing', () => {
  expect(pageNumbersDialogDraft({})).toEqual({
    format: 'decimal',
    numbering: 'continue',
    start: '1',
    scope: 'section',
  });
});

test('an authored format the dialog cannot set reads as other, and Apply never writes it', () => {
  const initial = pageNumbersDialogDraft({ pageNumberFormat: 'chicago' });
  expect(initial.format).toBe('other');
  expect(pageNumbersDialogCommand(initial, initial)).toBeNull();
  // A whole-document start keeps the authored format: only the start is sent.
  expect(
    pageNumbersDialogCommand(initial, {
      ...initial,
      numbering: 'start',
      start: '3',
      scope: 'document',
    })
  ).toEqual({ type: 'setPageNumbering', start: 3, scope: 'document' });
  // Choosing decimal over the authored format is a change.
  expect(pageNumbersDialogCommand(initial, { ...initial, format: 'decimal' })).toEqual({
    type: 'setPageNumbering',
    format: 'decimal',
    scope: 'section',
  });
});

test('only the changed fields are sent, and a whole-document Apply sends both', () => {
  const initial = pageNumbersDialogDraft({ pageNumberFormat: 'lowerRoman', pageNumberStart: 1 });
  expect(pageNumbersDialogCommand(initial, { ...initial, start: '2' })).toEqual({
    type: 'setPageNumbering',
    start: 2,
    scope: 'section',
  });
  expect(pageNumbersDialogCommand(initial, { ...initial, scope: 'document' })).toEqual({
    type: 'setPageNumbering',
    format: 'lowerRoman',
    start: 1,
    scope: 'document',
  });
  expect(pageNumbersDialogCommand(initial, { ...initial, start: '10000' })).toBe('invalid');
});
