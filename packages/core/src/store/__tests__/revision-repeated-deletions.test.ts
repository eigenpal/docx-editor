import { describe, expect, test } from 'bun:test';
import {
  applyTreeOp,
  readOoxmlPart,
  reviewItemKey,
  revisionItemsOf,
  serializeOoxmlPart,
  type OoxmlPart,
} from '../index.ts';
import { planRevisionBatch } from '../store/revision-batch.ts';

// Two collaborators who suggest the deletion of one row or column at once leave two marks on it:
// `w:del` in `w:trPr` (ECMA-376 Part 1 §17.13.5.12) or `w:cellDel` in `w:tcPr` (§17.13.5.1).

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const mark = (name: string, id: number, author: string) =>
  `<w:${name} w:id="${id}" w:author="${author}"/>`;
const cell = (text: string, marks = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${marks}</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const row = (cells: string, marks = '') =>
  `<w:tr>${marks ? `<w:trPr>${marks}</w:trPr>` : ''}${cells}</w:tr>`;

function load(rows: string): OoxmlPart {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl><w:p/></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}

const both = (name: string) => mark(name, 1, 'Ann') + mark(name, 2, 'Bob');
const cases = {
  column: () =>
    load(row(cell('a', both('cellDel')) + cell('b')) + row(cell('c', both('cellDel')) + cell('d'))),
  row: () => load(row(cell('a') + cell('b'), both('del')) + row(cell('c') + cell('d'))),
};
const survivors = { column: ['b', 'd'], row: ['c', 'd'] };

function decide(part: OoxmlPart, action: 'accept' | 'reject', author?: string) {
  const keys = author
    ? revisionItemsOf(part)
        .filter((item) => item.author === author)
        .map(reviewItemKey)
    : undefined;
  const batch = planRevisionBatch(part, action, keys, undefined, { explicit: !!author });
  expect(batch.result.skipped).toEqual([]);
  const result = applyTreeOp(part, batch.ops[0]!);
  if (!result.ok) throw new Error(result.reason);
  const xml = serializeOoxmlPart(result.part);
  return {
    texts: [...xml.matchAll(/<w:t>(.*?)<\/w:t>/g)].map((match) => match[1]!),
    authors: [...new Set(revisionItemsOf(result.part).map((item) => item.author))],
  };
}

for (const kind of ['column', 'row'] as const) {
  describe(`one ${kind} that two people suggest to delete`, () => {
    test('reads as one suggestion for each of them', () => {
      expect(
        revisionItemsOf(cases[kind]())
          .map((item) => item.author)
          .sort()
      ).toEqual(['Ann', 'Bob']);
    });

    test('goes when both are accepted, and stays when both are rejected', () => {
      expect(decide(cases[kind](), 'accept')).toEqual({ texts: survivors[kind], authors: [] });
      expect(decide(cases[kind](), 'reject')).toEqual({ texts: ['a', 'b', 'c', 'd'], authors: [] });
    });

    for (const [author, other] of [
      ['Ann', 'Bob'],
      ['Bob', 'Ann'],
    ] as const) {
      test(`goes when only the suggestion of ${author} is accepted`, () => {
        expect(decide(cases[kind](), 'accept', author)).toEqual({
          texts: survivors[kind],
          authors: [],
        });
      });
      test(`stays pending for ${other} when the suggestion of ${author} is rejected`, () => {
        expect(decide(cases[kind](), 'reject', author)).toEqual({
          texts: ['a', 'b', 'c', 'd'],
          authors: [other],
        });
      });
    }
  });
}
