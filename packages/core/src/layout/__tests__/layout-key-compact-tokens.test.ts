// Layout keys with compact tokens: one-letter role tags, short kind codes, and node ids written
// relative to the parent's id. The token is shorter, so less text is hashed, but it must still
// tell every two different contents apart.

import { expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlNode } from '@docx-editor.dev/core/store';
import { layoutNodeDigest, paragraphLayoutKey } from '../layout-cache.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

type Element = Exclude<OoxmlNode, { kind: 'textValue' }>;

function firstBlock(xml: string, declarations = ''): Element {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}" ${declarations}><w:body>${xml}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const body = read.part.root.children[0]!;
  if (body.kind === 'textValue') throw new Error('missing body');
  const block = body.children[0]!;
  if (block.kind === 'textValue') throw new Error('missing block');
  return block;
}

const keyOf = (paragraph: OoxmlNode) =>
  paragraphLayoutKey({ paragraph, properties: [], width: 100, producer: 'p' });

test('a text change changes the key, at every depth', () => {
  const run = (text: string) =>
    `<w:r><w:rPr><w:b/><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const paragraph = (text: string) => `<w:p><w:pPr><w:jc w:val="left"/></w:pPr>${run(text)}</w:p>`;
  const table = (text: string) =>
    `<w:tbl><w:tblPr/><w:tr><w:tc><w:tcPr/>${paragraph(text)}</w:tc></w:tr></w:tbl>`;
  for (const build of [paragraph, table]) {
    const base = keyOf(firstBlock(build('alpha beta')));
    expect(keyOf(firstBlock(build('alpha beta')))).toBe(base);
    for (const text of ['alpha betb', 'alpha beta ', 'alpha', '', 'ALPHA BETA'])
      expect(keyOf(firstBlock(build(text)))).not.toBe(base);
  }
});

test('an element namespace is part of the key', () => {
  // `x:sz` is a foreign element that layout ignores; `w:sz` sets the font size. Both demote to
  // generic nodes with the same local name and id, so only the namespace tells them apart.
  const of = (prefix: string) =>
    keyOf(
      firstBlock(
        `<w:p><w:r><w:rPr><${prefix}:sz w:val="40"/></w:rPr><w:t>x</w:t></w:r></w:p>`,
        'xmlns:x="urn:example:other"'
      )
    );
  expect(of('x')).not.toBe(of('w'));
});

/** `node` with its id replaced, and every descendant's id rebased onto the new one. */
function withId(node: Element, id: string): Element {
  const rebase = (child: OoxmlNode, index: number): OoxmlNode =>
    child.kind === 'textValue' ? child : withId(child, `${id}.${index}`);
  return { ...node, id, children: node.children.map(rebase) } as Element;
}

test('a relative id and a full id never share a token', () => {
  const paragraph = firstBlock('<w:p><w:r><w:t>x</w:t></w:r></w:p>');
  const run = paragraph.children[0] as Element;
  // The same run under the same paragraph id, with ids that a relative and a full encoding
  // could confuse: `<p>.0`, a full id that spells the relative form, and an unrelated id.
  const variants = [
    `${paragraph.id}.0`,
    `${paragraph.id}.1`,
    `${paragraph.id}0`,
    `r0`,
    `a${paragraph.id}.0`,
    `${paragraph.id}.0.0`,
  ].map((id) => ({ ...paragraph, children: [withId(run, id)] }) as Element);
  const keys = variants.map(keyOf);
  expect(new Set(keys).size).toBe(keys.length);
  // A node read as a digest stands alone: its full id is in its own token.
  const digests = variants.map((variant) => layoutNodeDigest(variant.children[0]!));
  expect(new Set(digests).size).toBe(digests.length);
});

test('the paragraph id itself is in the key', () => {
  const paragraph = firstBlock('<w:p><w:r><w:t>x</w:t></w:r></w:p>');
  expect(keyOf(withId(paragraph, `${paragraph.id}9`))).not.toBe(keyOf(paragraph));
});
