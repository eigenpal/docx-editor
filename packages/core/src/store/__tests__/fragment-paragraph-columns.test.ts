// The columns of a pasted paragraph over cells: a tab character (`w:tab`, §17.3.3.32) in
// visible run content starts the next column. Deleted content and fields split nothing.

import { describe, expect, test } from 'bun:test';
import type { OoxmlNode } from '../package/ooxml-tree.ts';
import { paragraphColumns } from '../store/fragment-paragraph-columns.ts';
import { bodyOf, buildPackage } from './clipboard-fragment-fixtures.ts';

function paragraph(xml: string): OoxmlNode {
  const pkg = buildPackage(`<w:p>${xml}</w:p>`);
  return bodyOf(pkg.parts.get(pkg.mainDocumentPart)!).children[0]!;
}

/** A compact view of a node: element names with their text, `|` for a tab. */
function view(node: OoxmlNode): string {
  if (node.kind === 'textValue') return node.value;
  if (node.kind === 'tab') return '|';
  const inner = node.children.map(view).join('');
  if (node.localName === 't' || node.localName === 'delText') return inner;
  return `${node.localName}(${inner})`;
}

const columns = (xml: string) => paragraphColumns(paragraph(xml)).map(view);

describe('paragraphColumns', () => {
  test('splits run content at each tab and keeps the run properties in each part', () => {
    expect(columns('<w:r><w:rPr><w:b/></w:rPr><w:t>a</w:t><w:tab/><w:t>b</w:t></w:r>')).toEqual([
      'p(r(rPr(b())a))',
      'p(r(rPr(b())b))',
    ]);
  });

  test('keeps the paragraph properties in each part', () => {
    expect(
      columns('<w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>a</w:t><w:tab/><w:t>b</w:t></w:r>')
    ).toEqual(['p(pPr(jc())r(a))', 'p(pPr(jc())r(b))']);
  });

  test('splits a hyperlink and an insertion around the tab', () => {
    expect(
      columns(
        '<w:hyperlink w:anchor="x"><w:r><w:t>a</w:t><w:tab/><w:t>b</w:t></w:r></w:hyperlink>' +
          '<w:ins w:id="1" w:author="A"><w:r><w:tab/><w:t>c</w:t></w:r></w:ins>'
      )
    ).toEqual(['p(hyperlink(r(a)))', 'p(hyperlink(r(b)))', 'p(ins(r(c)))']);
  });

  test('a leading, a doubled, and a trailing tab make empty parts', () => {
    expect(columns('<w:r><w:tab/><w:t>a</w:t><w:tab/><w:tab/></w:r>')).toEqual([
      'p()',
      'p(r(a))',
      'p()',
      'p()',
    ]);
  });

  test('splits a literal tab character in run text', () => {
    expect(
      columns('<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">a\tb\t</w:t></w:r>')
    ).toEqual(['p(r(rPr(b())a))', 'p(r(rPr(b())b))', 'p()']);
  });

  test('a tab in deleted content splits nothing', () => {
    expect(
      columns(
        '<w:r><w:t>a</w:t></w:r><w:del w:id="1" w:author="A"><w:r><w:tab/></w:r></w:del>' +
          '<w:r><w:t>b</w:t></w:r>'
      )
    ).toHaveLength(1);
  });

  test('a paragraph with a field stays whole', () => {
    expect(
      columns(
        '<w:r><w:t>a</w:t><w:tab/></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
          '<w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>'
      )
    ).toHaveLength(1);
  });

  test('a paragraph with no tab is returned as it is', () => {
    const node = paragraph('<w:r><w:t>a</w:t></w:r>');
    expect(paragraphColumns(node)).toEqual([node]);
  });
});
