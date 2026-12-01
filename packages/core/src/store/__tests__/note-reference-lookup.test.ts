// The lookup of one note's reference (footnoteReference, CT_FtnEdnRef; ECMA-376 Part 1,
// 17.11.14) has no hit cap and no nesting cutoff, so it cannot report a present reference as
// absent.

import { expect, test } from 'bun:test';
import { collectNoteReferences, readOoxmlPart, type OoxmlPart } from '../package/index.ts';
import { findNoteReference, MAX_NOTE_REFERENCE_SCAN } from '../package/note-references.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function bodyPart(body: string): OoxmlPart {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`,
    {
      name: '/word/document.xml',
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
    }
  );
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}

const cite = (id: number, text = 'x') =>
  `<w:p><w:r><w:t>${text}</w:t></w:r><w:r><w:footnoteReference w:id="${id}"/></w:r></w:p>`;

test('a reference after more than the scan hit cap is found', () => {
  const part = bodyPart(cite(1).repeat(MAX_NOTE_REFERENCE_SCAN) + cite(2, 'Late'));
  expect(collectNoteReferences(part).some((hit) => hit.noteId === 2)).toBe(false);
  const hit = findNoteReference(part, 'footnote', 2);
  expect(hit?.atomOffset).toBe(4);
  expect(findNoteReference(part, 'footnote', 3)).toBeNull();
  expect(findNoteReference(part, 'endnote', 2)).toBeNull();
});

test('a reference nested deeper than the scan depth cutoff is found', () => {
  const depth = 80;
  const nested =
    '<w:customXml w:element="a">'.repeat(depth) + cite(7, 'Deep') + '</w:customXml>'.repeat(depth);
  const part = bodyPart(cite(1) + nested);
  expect(collectNoteReferences(part).some((hit) => hit.noteId === 7)).toBe(false);
  expect(findNoteReference(part, 'footnote', 7)?.atomOffset).toBe(4);
  // The answer is cached by the part root, and a reference the scan holds is read from it.
  expect(findNoteReference(part, 'footnote', 7)?.atomOffset).toBe(4);
  expect(findNoteReference(part, 'footnote', 1)?.atomOffset).toBe(1);
});
