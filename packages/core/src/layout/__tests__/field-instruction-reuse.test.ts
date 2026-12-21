// ECMA-376 Part 1. w:fldChar (CT_FldChar, §17.16.18) uses ST_FldCharType
// (§17.18.29). Between begin and separate, w:instrText (CT_Text, §17.16.23)
// holds instructions. Plain w:t (CT_Text, §17.3.3.31) there keeps these
// paragraphs in the flow. Each w:p (CT_P, §17.3.1.22) contains w:r (CT_R, §17.3.2.25).
import { expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement } from '@docx-editor.dev/core/store';
import { scanFieldInstructionParagraphs } from '../field-instruction-paragraphs.ts';

const paragraph = (content: string) => `<w:p><w:r>${content}</w:r></w:p>`;
const code = paragraph('<w:instrText>value</w:instrText>');
const start = paragraph('<w:fldChar w:fldCharType="begin"/>');
const end = paragraph('<w:fldChar w:fldCharType="separate"/><w:fldChar w:fldCharType="end"/>');

function story(size: number, edit = -1) {
  const inner = Array.from({ length: size }, (_, i) =>
    i === edit ? paragraph('<w:t>value</w:t>') : code
  );
  const part = readOoxmlPart(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${start}${inner.join('')}${end}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!part.ok) throw Error(part.reason);
  const body = part.part.root.children[0]!;
  if (body.kind === 'textValue') throw Error('missing body');
  return body.children.map((block) => {
    if (block.kind !== 'paragraph') throw Error('expected a paragraph');
    return block;
  });
}

// Observe the reader at the paragraph boundary without changing global methods.
function observed(block: OoxmlElement, visited: Set<string>) {
  return new Proxy(block, {
    get(target, key, receiver) {
      if (key === 'children') visited.add(target.id);
      return Reflect.get(target, key, receiver);
    },
  });
}

for (const count of [8, 1024, 5000]) {
  test(`field instruction read limits after editing one of ${count} paragraphs`, () => {
    const visited = new Set<string>();
    const original = story(count).map((block) => observed(block, visited));
    const at = Math.floor(count / 2);
    const changed = [...original];
    // The edit replaces one immutable paragraph and keeps its ID.
    changed[at + 1] = observed(story(count, at)[at + 1]!, visited);
    expect(changed[at + 1]!.id).toBe(original[at + 1]!.id);
    const inside = Array.from({ length: count }, (_, i) => i + 1);
    function check(blocks: readonly OoxmlElement[], plainText: boolean, expected: string[]) {
      visited.clear();
      const result = scanFieldInstructionParagraphs(blocks);
      expect([...result.spanned]).toEqual(inside);
      expect([...result.inside]).toEqual(plainText ? [] : inside);
      expect(result.joins).toEqual(plainText ? [] : [{ first: 0, last: count + 1 }]);
      expect(visited.size, 'scanFieldInstructionParagraphs: paragraph child lists read').toBe(
        expected.length
      );
      expect(
        expected.every((id) => visited.has(id)),
        'scanFieldInstructionParagraphs read a different paragraph'
      ).toBe(true);
    }
    check(
      original,
      false,
      original.map((block) => block.id)
    );
    check([...original], false, []);
    check(changed, true, [changed[at + 1]!.id]);
    check(original, false, []);
    check(changed, true, []);
  });
}
