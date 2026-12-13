import { expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement } from '../package/ooxml-tree.ts';
import { repeatedRunChange } from '../store/repeated-run-change.ts';

function run(id: number, current = 'b', previous = 'i', value = '1') {
  const parsed = readOoxmlPart(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body><w:p><w:pPr/><w:r><w:rPr>
        <w:${current}/>
        <w:rPrChange w:id="${id}" w:author="Editor ${id}" w:date="2024-09-0${id}T00:00:00Z">
          <w:rPr><w:${previous} w:val="${value}"/></w:rPr>
        </w:rPrChange>
      </w:rPr><w:t>word</w:t></w:r></w:p></w:body>
    </w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!parsed.ok) throw new Error('Invalid fixture');
  function child(parent: OoxmlElement, name: string): OoxmlElement {
    const item = parent.children.find((c) => c.kind !== 'textValue' && c.localName === name);
    if (!item || item.kind === 'textValue') throw new Error(name);
    return item;
  }
  const paragraph = child(child(parsed.part.root, 'body'), 'p');
  const properties = child(child(paragraph, 'r'), 'rPr');
  return {
    args: [child(properties, 'rPrChange'), properties] as const,
    scope: child(paragraph, 'pPr'),
  };
}

test('repeated formatting can share a result across authors only for the same old and new properties', () => {
  let calls = 0;
  const signature = repeatedRunChange(() => ++calls);
  const first = run(1);
  expect(signature(...first.args)).toBe(1);
  expect(signature(...run(2).args)).toBe(1);
  expect(signature(...run(3, 'b', 'i', '0').args)).toBe(2);
  expect(signature(...run(4, 'b', 'b').args)).toBe(3);
  expect(signature(...run(5, 'i').args)).toBe(4);
  expect(signature(...first.args)).toBe(1);
});

test('a paragraph change or another review pass resolves the formatting again', () => {
  const first = run(1);
  const other = run(2);
  let calls = 0;
  const resolve = () => ++calls;
  const effect = repeatedRunChange(resolve);
  expect(effect(...first.args, first.scope)).toBe(1);
  expect(effect(...other.args, first.scope)).toBe(1);
  expect(effect(...other.args, other.scope)).toBe(2);
  expect(repeatedRunChange(resolve)(...first.args, first.scope)).toBe(3);
});
