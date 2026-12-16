// A space before a closing mark is no break opportunity (UAX #14 LB13): the word, the space,
// and the mark wrap together, as in French `mot :`. A space before `/` or before a leader
// (a run of one mark, such as `.....`) still breaks.

import { expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';
import { elevenPointDefaults } from './fixtures/eleven-point-defaults.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** The text of each line of one paragraph, 6pt a character, in a 90pt measure. */
function lines(text: string): string[] {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const layout = layoutSemanticDocument(read.part, 1, {
    measurer: createFixedMeasurer(6, 12),
    styleCascade: elevenPointDefaults(),
    compatibilityMode: 15,
    geometry: { width: 234, height: 400, margin: { top: 0, bottom: 0, left: 72, right: 72 } },
  });
  return linesOf(layout).map((line) => line.spans.map((span) => span.text).join(''));
}

test('a closing mark after a space wraps with the word before the space', () => {
  // "aaaaa bbbbb cc" is 84pt; with " :" it is 96pt and crosses the 90pt measure.
  for (const mark of [':', ';', '!', '?', ',', '.', ')', '%'])
    expect(lines(`aaaaa bbbbb cc ${mark} dd`)).toEqual(['aaaaa bbbbb ', `cc ${mark} dd`]);
});

test('a space before a slash is still a break opportunity', () => {
  expect(lines('aaaaa bbbbb cc / dd')).toEqual(['aaaaa bbbbb cc ', '/ dd']);
});

test('a space before a leader is a break opportunity', () => {
  expect(lines('aaaaa bbbbb cc ..... dd')).toEqual(['aaaaa bbbbb cc ', '..... dd']);
  expect(lines('aaaaa bbbbb cc ,,, dd')).toEqual(['aaaaa bbbbb cc ', ',,, dd']);
  // A mark before a period or an ellipsis opens a leader too.
  expect(lines('aaaaa bbbbb cc :\u2026\u2026 dd')).toEqual(['aaaaa bbbbb cc ', ':\u2026\u2026 dd']);
  expect(lines('aaaaa bbbbb cc :.... dd')).toEqual(['aaaaa bbbbb cc ', ':.... dd']);
  // Two different marks are no leader: `?!` stays with the word.
  expect(lines('aaaaa bbbbb cc ?! dd')).toEqual(['aaaaa bbbbb ', 'cc ?! dd']);
});

test('a period before a digit can start the next line after a space', () => {
  expect(lines('aaaaa bbbbb cc .136')).toEqual(['aaaaa bbbbb cc ', '.136']);
  expect(lines('aaaaa bbbbb cc .0')).toEqual(['aaaaa bbbbb cc ', '.0']);
  expect(lines('aaaaa bbbbb cc .end')).toEqual(['aaaaa bbbbb ', 'cc .end']);
});
