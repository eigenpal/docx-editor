// A space before a closing mark is no break opportunity (UAX #14 LB13): the word, the space,
// and the mark wrap together, as in French `mot :`. An ellipsis or a middle dot after a space
// stays with the word before it too. A space before `/` still breaks.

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

test('an ellipsis or a middle dot after a space wraps with the word before the space', () => {
  for (const mark of ['\u2026', '\u00b7'])
    expect(lines(`aaaaa bbbbb cc ${mark}${mark} dd`)).toEqual([
      'aaaaa bbbbb ',
      `cc ${mark}${mark} dd`,
    ]);
});

test('a space before a slash is still a break opportunity', () => {
  expect(lines('aaaaa bbbbb cc / dd')).toEqual(['aaaaa bbbbb cc ', '/ dd']);
});
