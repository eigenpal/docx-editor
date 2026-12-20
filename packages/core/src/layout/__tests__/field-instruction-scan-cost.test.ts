// The field-code scan runs over every story block list on a full layout pass, and on each
// keystroke inside multi-paragraph field codes. It stays linear in paragraphs and markers:
// each field marks its range once, and a field nested past `MAX_FIELD_NESTING` is skipped.
// ECMA-376 Part 1. Each w:p (CT_P, §17.3.1.22) has a w:r (CT_R, §17.3.2.25).
// The w:fldChar markers (CT_FldChar, §17.16.18) use ST_FldCharType (§17.18.29).
// The field code text is w:instrText (CT_Text, §17.16.23).

import { describe, expect, spyOn, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement } from '@docx-editor.dev/core/store';
import { scanFieldInstructionParagraphs } from '../field-instruction-paragraphs.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const begin =
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>IF "</w:instrText></w:r>';
const end =
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>';

function blocksOf(paragraphs: readonly string[]): OoxmlElement[] {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${paragraphs.map((p) => `<w:p>${p}</w:p>`).join('')}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  const body = result.part.root.children.find((child) => child.kind !== 'textValue')!;
  return (body as OoxmlElement).children as OoxmlElement[];
}

// Count both passes over the blocks and all attempted inserts in the result sets.
// Set.size alone hides a repeated walk of an overlapping field's range.
function checkedScan(blocks: readonly OoxmlElement[]) {
  let visits = 0;
  const observed = new Proxy(blocks, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) visits++;
      return Reflect.get(target, key, receiver);
    },
  });
  const add = spyOn(Set.prototype, 'add');
  let result: ReturnType<typeof scanFieldInstructionParagraphs>;
  let writes = 0;
  try {
    result = scanFieldInstructionParagraphs(observed);
    for (const entry of add.mock.results) {
      if (entry.value === result.inside || entry.value === result.spanned) writes++;
    }
  } finally {
    add.mockRestore();
  }
  const owner = 'layout/field-instruction-paragraphs.ts#scanFieldInstructionParagraphs';
  const limit = 2 * blocks.length;
  expect(visits, owner + ' did not read the generated story').toBeGreaterThanOrEqual(blocks.length);
  expect(visits, owner + ' scans each block at most twice').toBeLessThanOrEqual(limit);
  expect(writes, owner + ' adds each paragraph to each result at most once').toBe(
    result.inside.size + result.spanned.size
  );
  return result;
}

/** `count` fields, each nested in the one before, every character in its own paragraph. */
const nested = (count: number) =>
  blocksOf([
    ...Array.from({ length: count }, () => begin),
    ...Array.from({ length: count }, () => end),
  ]);

describe('the field-code scan cost', () => {
  test('deep nesting keeps the fields within the cap and stays linear', () => {
    for (const count of [1000, 4000]) {
      const blocks = nested(count);
      // The four outer fields stay. The outermost field spans all the inner paragraphs.
      for (let pass = 0; pass < 2; pass++) {
        const result = checkedScan(blocks);
        expect(result.inside.size).toBe(2 * count - 2);
        expect(result.spanned.size).toBe(2 * count - 2);
        expect(result.joins).toHaveLength(4);
      }
    }
  });

  test('fields that each span the whole story mark it once', () => {
    const story = (count: number) =>
      blocksOf([
        begin + begin + begin,
        ...Array.from({ length: count }, () => '<w:r><w:instrText>x</w:instrText></w:r>'),
        end + end + end,
      ]);
    for (const count of [5000, 20_000]) {
      const blocks = story(count);
      for (let pass = 0; pass < 2; pass++) {
        const result = checkedScan(blocks);
        expect(result.inside.size).toBe(count);
        expect(result.spanned.size).toBe(count);
        expect(result.joins).toHaveLength(3);
      }
    }
  });
});
