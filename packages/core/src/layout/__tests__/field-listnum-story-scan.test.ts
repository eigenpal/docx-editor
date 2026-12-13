// `storyHasListNumFields` skips the paragraph scan for a block with no field instruction.
// A LISTNUM field needs `w:instrText` (17.16.23) or `w:fldSimple` (17.16.19), so the answer
// for a block with neither is false, and a field split over several instruction runs counts.

import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  WML_NAMESPACE_URI,
  type OoxmlElement,
} from '../../store/package/ooxml-tree.ts';
import { storyHasListNumFields } from '../field-listnum-scan.ts';

function blocks(body: string): OoxmlElement[] {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body>${body}</w:body></w:document>`,
    {
      name: '/word/document.xml',
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
    }
  );
  if (!result.ok) throw new Error(result.reason);
  const bodyNode = result.part.root.children[0] as OoxmlElement;
  return bodyNode.children.filter((node): node is OoxmlElement => node.kind !== 'textValue');
}

const plain = '<w:p><w:r><w:t>text</w:t></w:r></w:p>';
const cell = (content: string) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1000"/></w:tblGrid><w:tr><w:tc>${content}</w:tc></w:tr></w:tbl>`;
const splitField =
  '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>LIST</w:instrText></w:r>' +
  '<w:r><w:instrText>NUM </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  '<w:r><w:t>1)</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
const otherField =
  '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';

describe('the story scan for LISTNUM fields', () => {
  test('blocks without a field instruction hold none', () => {
    expect(storyHasListNumFields(blocks(plain + cell(plain)))).toBe(false);
  });

  test('another field is scanned and does not count', () => {
    expect(storyHasListNumFields(blocks(plain + otherField))).toBe(false);
  });

  test('a field split over instruction runs counts, in a table cell too', () => {
    expect(storyHasListNumFields(blocks(plain + splitField))).toBe(true);
    expect(storyHasListNumFields(blocks(plain + cell(splitField)))).toBe(true);
  });

  test('checks the changed row after a field-free scan, including a nested table', () => {
    const [original] = blocks(cell(plain));
    const [nested] = blocks(cell(cell(splitField) + plain));
    if (original?.kind !== 'table' || nested?.kind !== 'table') throw new Error('expected tables');
    expect(storyHasListNumFields([original])).toBe(false);
    const changed = {
      ...original,
      children: [
        ...original.children,
        ...nested.children.filter((child) => child.kind === 'tableRow'),
      ],
    };
    expect(storyHasListNumFields([changed])).toBe(true);
    expect(storyHasListNumFields([original])).toBe(false);
  });

  test('a simple field counts', () => {
    const simple =
      '<w:p><w:fldSimple w:instr="LISTNUM"><w:r><w:t>1)</w:t></w:r></w:fldSimple></w:p>';
    expect(storyHasListNumFields(blocks(simple))).toBe(true);
  });
});
