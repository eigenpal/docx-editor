import { expect, test } from 'bun:test';
import { readOoxmlPart, WML_NAMESPACE_URI, type OoxmlPart } from '../package/ooxml-tree.ts';
import { carriedFieldDepth, inComplexField } from '../store/cross-paragraph-field.ts';

const begin = '<w:r><w:fldChar w:fldCharType="begin"/></w:r>';
const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const run = '<w:r><w:t>Result</w:t></w:r>';

// Both versions share the complete table, including any unmatched field end.
function revisions(prefix: string, content: string) {
  const xml =
    `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body><w:p>${prefix}</w:p>` +
    `<w:tbl><w:tr><w:tc>${content}</w:tc></w:tr></w:tbl><w:p>${run}</w:p></w:body></w:document>`;
  const read = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'application/xml' });
  if (!read.ok) throw Error(read.reason);
  const part = read.part;
  const body = part.root.children[0];
  if (body?.kind !== 'body') throw Error('Missing body');
  const [, table, last] = body.children;
  if (table?.kind !== 'table' || last?.kind !== 'paragraph') throw Error('Missing table');
  const row = table.children[0];
  const cell = row?.kind === 'tableRow' && row.children[0];
  if (!cell || cell.kind !== 'tableCell') throw Error('Missing cell');
  const first = cell.children[0];
  if (first?.kind !== 'paragraph') throw Error('Missing paragraph');
  const withoutPrefix = (): OoxmlPart => ({
    ...part,
    root: { ...part.root, children: [{ ...body, children: [table, last] }] },
  });
  return { part, first, last, second: cell.children[1], withoutPrefix };
}

test('a field that opens before a shared table can close inside it', () => {
  const { part, first, last, withoutPrefix } = revisions(begin + begin, `<w:p>${run}${end}</w:p>`);
  expect(carriedFieldDepth(withoutPrefix(), last.id)).toBe(0);
  expect(carriedFieldDepth(part, first.id)).toBe(2);
  expect(inComplexField(part, first, first.children[0]!.id)).toBe(true);
  expect(carriedFieldDepth(part, last.id)).toBe(1);
  expect(inComplexField(withoutPrefix(), first, first.children[0]!.id)).toBe(false);
});

test('a balanced field spanning cell paragraphs still protects its second paragraph', () => {
  const { part, first, second, last, withoutPrefix } = revisions(
    run,
    `<w:p>${begin}</w:p><w:p>${run}${end}</w:p>`
  );
  expect(carriedFieldDepth(part, first.id)).toBe(0);
  expect(carriedFieldDepth(part, last.id)).toBe(0);
  if (second?.kind !== 'paragraph') throw Error('Missing result');
  expect(carriedFieldDepth(withoutPrefix(), second.id)).toBe(1);
});

test('a field can open in the last cell and continue in the body', () => {
  const { part, last, withoutPrefix } = revisions(run, `<w:p>${begin}</w:p>`);
  expect(carriedFieldDepth(part, last.id)).toBe(1);
  expect(carriedFieldDepth(withoutPrefix(), last.id)).toBe(1);
});
