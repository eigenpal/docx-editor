import { expect, test } from 'bun:test';
import { readOoxmlPart, WML_NAMESPACE_URI } from '../package/ooxml-tree.ts';
import {
  canDeferFragmentPreparation,
  clipboardPolicySteps,
  mayHaveRemovedMarks,
} from '../store/clipboard-object-policy.ts';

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
