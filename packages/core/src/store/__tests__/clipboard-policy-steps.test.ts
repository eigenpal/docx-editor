import { expect, test } from 'bun:test';
import { readOoxmlPart, WML_NAMESPACE_URI } from '../package/ooxml-tree.ts';
import {
  canDeferFragmentPreparation,
  clipboardPolicySteps,
  mayHaveRemovedMarks,
  needsClipboardScan,
} from '../store/clipboard-deferral-policy.ts';

function rootWithFirstParagraph(first: string) {
  // The stack visits the first paragraph last. A Cut can interrupt the scan.
  const body = '<w:p><w:r><w:t>x</w:t></w:r></w:p>'.repeat(4200);
  const doc = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body><w:p>${first}</w:p>${body}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!doc.ok) throw new Error(doc.reason);
  return doc.part.root;
}

test('Cut cannot use the incomplete clipboard policy scan as permission to delete', () => {
  const root = rootWithFirstParagraph('<w:r><w:object/></w:r>');
  const scan = clipboardPolicySteps(root);
  expect(scan.next().done).toBe(false);
  expect(canDeferFragmentPreparation(root)).toBe(false);
  expect(scan.next()).toEqual({ done: true, value: false });
  expect(mayHaveRemovedMarks(root)).toBe(true);
});

test('clipboard text keeps deleted paragraph mark handling until a complete scan rules it out', () => {
  for (const first of [
    '',
    '<w:pPr><w:rPr><w:del w:id="1" w:author="A"/></w:rPr></w:pPr>',
    '<w:pPr><w:rPr><w:moveFrom w:id="2" w:author="B"/></w:rPr></w:pPr>',
  ]) {
    const root = rootWithFirstParagraph(first);
    const scan = clipboardPolicySteps(root);
    expect(scan.next().done).toBe(false);
    expect(mayHaveRemovedMarks(root)).toBe(true);
    expect(scan.next()).toEqual({ done: true, value: true });
    expect(mayHaveRemovedMarks(root)).toBe(!!first);
  }
});

function tableDocument(contents: string[]) {
  const tables = contents
    .map((content) => `<w:tbl><w:tr><w:tc><w:p>${content}</w:p></w:tc></w:tr></w:tbl>`)
    .join('');
  const doc = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body>${tables}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!doc.ok) throw new Error(doc.reason);
  const body = doc.part.root.children.find((child) => child.kind === 'body')!;
  return { root: doc.part.root, tables: body.children.filter((child) => child.kind === 'table') };
}

test('only complete tables without markers can skip clipboard walks', () => {
  const text = '<w:r><w:t>ok</w:t></w:r>';
  const marked = [
    '<w:pPr><w:sectPr/></w:pPr>',
    '<w:bookmarkStart w:id="1" w:name="here"/>',
    '<w:bookmarkEnd w:id="1"/>',
    '<w:commentRangeStart w:id="1"/>',
    '<w:commentRangeEnd w:id="1"/>',
    '<w:r><w:commentReference w:id="1"/></w:r>',
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r>',
    '<w:r><w:instrText>PAGE</w:instrText></w:r>',
  ];
  const { root, tables } = tableDocument([text, ...marked, text.repeat(6000)]);
  const scan = clipboardPolicySteps(root);
  expect(scan.next().done).toBe(false);
  expect(tables.every(needsClipboardScan)).toBe(true);
  expect(scan.next()).toEqual({ done: true, value: true });
  expect(tables.map(needsClipboardScan)).toEqual([false, ...marked.map(() => true), false]);
  expect(needsClipboardScan({ ...tables[0]!, children: [] })).toBe(true);
});

test('a refused table cannot suppress the object and note checks', () => {
  for (const item of ['object', 'drawing', 'pict', 'footnoteReference', 'endnoteReference']) {
    const { root, tables } = tableDocument([`<w:r><w:${item} w:id="1"/></w:r>`]);
    expect(canDeferFragmentPreparation(root)).toBe(false);
    expect(needsClipboardScan(tables[0]!)).toBe(true);
  }
});
