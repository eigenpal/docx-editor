import { expect, test } from 'bun:test';
import { readOoxmlPart, TreeDocumentStore } from '../index.ts';
import {
  deleteMayEmptyCommentRange,
  MAX_DELETE_BLOCK_NOTE_GATE_NODES,
} from '../store/tree-package-gates.ts';

function gate(inner: string) {
  const result = readOoxmlPart(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      `<w:body><w:p>${inner}</w:p></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!result.ok) throw Error(result.reason);
  const store = new TreeDocumentStore(result.part);
  const body = store.part.root.children[0];
  if (body?.kind !== 'body' || body.children[0]?.kind !== 'paragraph')
    throw Error('Expected paragraph');
  const id = body.children[0].id;
  const seen = new Set<string>();
  return (anyComment: () => boolean, paragraphId = id) =>
    deleteMayEmptyCommentRange(
      anyComment,
      store,
      { op: 'deleteText', paragraphId, start: 0, end: 1 },
      seen
    );
}

const word = '<w:r><w:t>word</w:t></w:r>';
test('a plain text deletion checks its paragraph before scanning the package', () => {
  const check = gate(word);
  let scans = 0;
  const hasComments = () => {
    scans++;
    return true;
  };
  expect(check(hasComments)).toBe(false);
  expect(scans).toBe(0);
  // An earlier op may have changed this target. Keep the conservative second check.
  expect(check(hasComments)).toBe(true);
  expect(scans).toBe(1);
});

// ECMA-376 Part 1 §17.13.4.4 and §17.13.4.3, w:commentRangeStart and
// w:commentRangeEnd (CT_MarkupRange), §17.13.4.5 w:commentReference (CT_Markup).
for (const marker of [
  '<w:commentRangeStart w:id="1"/>',
  '<w:commentRangeEnd w:id="1"/>',
  '<w:r><w:commentReference w:id="1"/></w:r>',
]) {
  test(`deletion near ${marker} still checks for comments`, () => {
    expect(gate(word + marker)(() => true)).toBe(true);
    expect(gate(word + marker)(() => false)).toBe(false);
  });
}

test('unknown or oversized targets do not suppress comment cleanup', () => {
  expect(gate(word)(() => true, 'missing')).toBe(true);
  expect(gate(word.repeat(MAX_DELETE_BLOCK_NOTE_GATE_NODES))(() => true)).toBe(true);
});
