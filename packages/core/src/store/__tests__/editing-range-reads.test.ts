import { expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart, WML_NAMESPACE_URI } from '../package/ooxml-tree.ts';
import { editingRange, hasEditingRange } from '../store/editing-ranges.ts';
import { applyTreeOp } from '../store/tree-ops.ts';

const paragraph = (at: number) =>
  `<w:p><w:r><w:t>[</w:t></w:r><w:permStart w:id="${at}" w:edGrp="everyone"/>` +
  `<w:r><w:t>abc</w:t></w:r><w:permEnd w:id="${at}"/><w:r><w:t>]</w:t></w:r></w:p>`;

function sample(size: number, withField = false) {
  const marker = (kind: string) => '<w:r><w:fldChar w:fldCharType="' + kind + '"/></w:r>';
  const field = withField
    ? '<w:p>' +
      marker('begin') +
      marker('separate') +
      '</w:p>' +
      paragraph(size) +
      '<w:p>' +
      marker('end') +
      '</w:p>'
    : '';
  const body = field + Array.from({ length: size }, (_, i) => paragraph(i)).join('');
  const read = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body>${body}</w:body></w:document>`,
    {
      name: '/word/document.xml',
      contentType: 'application/xml',
    }
  );
  if (!read.ok) throw new Error(read.reason);
  const { root } = read.part;
  const story = root.children[0];
  if (root.kind !== 'document' || story?.kind !== 'body') throw new Error('missing body');
  let visits = 0;
  const watched = {
    ...story,
    get children() {
      visits++;
      return story.children;
    },
  };
  const part: OoxmlPart = { ...read.part, root: { ...root, children: [watched] } };
  return {
    part,
    visits: () => visits,
    id: story.children.at(-1)!.id,
    inside: story.children[1]!.id,
  };
}

for (const size of [4, 1024]) {
  test(`editing range read limits for ${size} grants and repeated toolbar queries`, () => {
    const { part, id, visits } = sample(size);
    expect(hasEditingRange(part)).toBe(true);
    expect(visits()).toBe(1);
    const answer = editingRange(part, id, 1, 4);
    expect(answer).toMatchObject({ start: 1, end: 4 });
    for (let i = 0; i < 20; i++) expect(editingRange(part, id, 1, 4)).toBe(answer);
    expect(editingRange(part, id, 0, 1)).toBeUndefined();
    expect(editingRange(part, id, 1, 5)).toBeUndefined();
    expect(visits()).toBe(1);
    const changed = applyTreeOp(part, { op: 'insertText', paragraphId: id, offset: 2, text: 'x' });
    if (!changed.ok) throw new Error(changed.reason);
    expect(editingRange(changed.part, id, 1, 5)).toMatchObject({ start: 1, end: 5 });
    expect(editingRange(part, id, 1, 5)).toBeUndefined();
  });
}

test('a document with field markers shares the field reader across permission queries', () => {
  const { part, visits, id, inside } = sample(256, true);
  expect(hasEditingRange(part)).toBe(true);
  expect(visits()).toBe(2);
  for (let i = 0; i < 20; i++) {
    expect(editingRange(part, inside, 1, 4)).toBeUndefined();
    expect(editingRange(part, id, 1, 4)).toMatchObject({ start: 1, end: 4 });
  }
  expect(visits()).toBe(2);
});

test('repeated or misordered ends in another paragraph invalidate the pair', () => {
  const first = paragraph(1);
  const last = '<w:p><w:permEnd w:id="1"/></w:p>';
  for (const body of [last + first, first + last]) {
    const read = readOoxmlPart(
      `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body>${body}</w:body></w:document>`,
      { name: '/word/document.xml', contentType: 'application/xml' }
    );
    if (!read.ok) throw new Error(read.reason);
    expect(hasEditingRange(read.part)).toBe(false);
  }
});
