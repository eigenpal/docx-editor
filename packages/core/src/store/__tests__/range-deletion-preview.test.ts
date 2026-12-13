import { expect, test } from 'bun:test';
import { carryIndexToHistoryRoot, findNode, parentNodeOf } from '../package/ooxml-edit.ts';
import { readOoxmlPart, WML_NAMESPACE_URI, type OoxmlPart } from '../package/ooxml-tree.ts';
import { previewRangeDeletion } from '../store/range-deletion-preview.ts';
import { applyTreeOp, type TreeDocOp } from '../store/tree-ops.ts';

const styled = '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr></w:p>';
const text = '<w:p><w:r><w:t>abc</w:t></w:r></w:p>';

function documentPart(body: string) {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body>${body}<w:sectPr/></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!read.ok) throw Error(read.reason);
  const part = read.part;
  const root = part.root.children[0]!;
  if (root.kind !== 'body') throw Error('missing body');
  const paragraphs = root.children.filter((node) => node.kind === 'paragraph');
  findNode(part, root.id);
  return { part, paragraphs };
}

function consecutiveJoins(paragraphs: readonly { id: string }[]): TreeDocOp[] {
  return paragraphs.slice(1).map((node) => ({
    op: 'joinParagraphs',
    firstId: paragraphs[0]!.id,
    secondId: node.id,
  }));
}

function applySeparately(part: OoxmlPart, ops: readonly TreeDocOp[]) {
  for (const op of ops) {
    const applied = applyTreeOp(part, op, { deferValidation: true });
    if (!applied.ok) return { part, refusal: applied.reason };
    part = applied.part;
  }
  return { part, refusal: null };
}

function check(part: OoxmlPart, ops: readonly TreeDocOp[]) {
  const actual = previewRangeDeletion(part, ops);
  if (actual.part !== part) carryIndexToHistoryRoot(actual.part.root, part.root);
  // Independent roots start with the same allocator. A restored preview
  // otherwise reserves every id minted for a carried paragraph mark.
  const baseline = { ...part, root: { ...part.root } };
  expect(actual).toEqual(applySeparately(baseline, ops));
  return actual;
}

test('joins of empty paragraphs keep the first style, the untouched ends, and exact parent links', () => {
  const { part, paragraphs } = documentPart(text + styled + '<w:p/>'.repeat(120) + styled + text);
  const middle = paragraphs.slice(1, -1);
  const result = previewRangeDeletion(part, consecutiveJoins(middle));
  expect(result.refusal).toBeNull();
  const first = middle[0]!;
  expect(findNode(result.part, first.id)).toBe(first);
  const body = parentNodeOf(result.part, first.id)!;
  expect(body.children.slice(0, 3)).toEqual([paragraphs[0], first, paragraphs.at(-1)]);
  for (const sibling of middle.slice(1)) expect(findNode(result.part, sibling.id)).toBeNull();
  carryIndexToHistoryRoot(result.part.root, part.root);
  for (const original of paragraphs) expect(findNode(part, original.id)).toBe(original);
  expect(result).toEqual(applySeparately(part, consecutiveJoins(middle)));
});

test('preview keeps carried section properties, tracked marks, and runs on a partial edge', () => {
  const { part, paragraphs } = documentPart(
    styled +
      '<w:p/>'.repeat(9) +
      '<w:p><w:pPr><w:sectPr><w:pgSz w:w="6500"/></w:sectPr></w:pPr></w:p>' +
      '<w:p/>'.repeat(11) +
      '<w:p><w:pPr><w:rPr><w:ins w:id="7" w:author="Ada"/></w:rPr></w:pPr></w:p>' +
      text
  );
  const result = check(part, [
    { op: 'deleteText', paragraphId: paragraphs.at(-1)!.id, start: 0, end: 1 },
    ...consecutiveJoins(paragraphs),
  ]);
  expect(result.refusal).toBeNull();
});

test('preview stops at a skipped sibling even after a valid group of joins', () => {
  const { part, paragraphs } = documentPart('<w:p/>'.repeat(9));
  const ops = consecutiveJoins(paragraphs);
  ops.splice(4, 1);
  expect(check(part, ops).refusal).toBe('not-adjacent-siblings');
});

test('clearing whole runs matches separate leaf deletions and preserves non-text children', () => {
  const format = '<w:pPr><w:pStyle w:val="Heading1"/><w:rPr><w:b/></w:rPr></w:pPr>';
  const content =
    '<w:r><w:rPr><w:b/></w:rPr><w:t>x</w:t><w:tab/><w:t>y</w:t><w:br/></w:r>' +
    '<w:ins w:id="1" w:author="Ada"><w:r><w:t>new</w:t></w:r></w:ins>' +
    '<w:del w:id="2" w:author="Ada"><w:r><w:delText>old</w:delText></w:r></w:del>';
  const bookmark = '<w:bookmarkStart w:id="0" w:name="here"/><w:bookmarkEnd w:id="0"/>';
  const body = `<w:p>${format}${content}</w:p>`;
  for (const suffix of [
    '',
    bookmark,
    '<w:r><w:t/></w:r>',
    '<w:r><w:commentReference w:id="5"/></w:r>',
  ]) {
    const { part, paragraphs } = documentPart(
      body.repeat(4) + `<w:p>${format}${content}${suffix}</w:p>`
    );
    const ops: TreeDocOp[] = paragraphs.map((node) => ({
      op: 'deleteText',
      paragraphId: node.id,
      start: 0,
      end: 10,
    }));
    ops.push(...consecutiveJoins(paragraphs));
    const actual = previewRangeDeletion(part, ops);
    expect(actual.refusal).toBeNull();
    let expected = { ...part, root: { ...part.root } };
    for (const op of ops) {
      // The non-deferred path removes every leaf, then its owner, then the run.
      const result = applyTreeOp(expected, op);
      if (!result.ok) throw Error(result.reason);
      expected = result.part;
    }
    expect(actual.part).toEqual(expected);
  }
});
