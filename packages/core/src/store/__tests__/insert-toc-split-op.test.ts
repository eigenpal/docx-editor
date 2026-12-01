// `insertToc` with `splitAt`: split the anchor, then put the TOC between the halves.

import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  serializeOoxmlPart,
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { applyTreeOp, validateTreeOp } from '../store/tree-ops.ts';
import type { TreeDocOp } from '../store/tree-op-types.ts';

const W = WML_NAMESPACE_URI;

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const bodyOf = (part: OoxmlPart) => part.root.children[0] as OoxmlElement;
const firstParagraphId = (part: OoxmlPart) =>
  bodyOf(part).children.find((child) => child.kind === 'paragraph')!.id;
const textOf = (part: OoxmlPart, node: OoxmlElement) =>
  [
    ...serializeOoxmlPart({ ...part, root: node as never }).matchAll(
      /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g
    ),
  ]
    .map((match) => match[1])
    .join('');
const shape = (part: OoxmlPart) =>
  bodyOf(part).children.flatMap((child) =>
    child.kind === 'textValue'
      ? []
      : child.kind === 'paragraph'
        ? [`p:${textOf(part, child)}`]
        : [child.localName]
  );

function tocOp(
  part: OoxmlPart,
  over: Partial<Extract<TreeDocOp, { op: 'insertToc' }>> = {}
): Extract<TreeDocOp, { op: 'insertToc' }> {
  const heading = firstParagraphId(part);
  return {
    op: 'insertToc',
    beforeParagraphId: heading,
    instruction: 'TOC \\o "1-3" \\h',
    alias: 'TOC',
    entries: [
      {
        level: 0,
        text: 'Hea',
        headingParagraphId: heading,
        bookmarkName: '_Toc1',
        pageNumberText: '1',
      },
    ],
    bookmarksToCreate: [{ paragraphId: heading, name: '_Toc1' }],
    ...over,
  };
}

describe('insertToc splitAt', () => {
  test('splits the anchor and puts the TOC between the halves', () => {
    const part = load('<w:p><w:r><w:t>Heading</w:t></w:r></w:p>');
    const result = applyTreeOp(part, tocOp(part, { splitAt: 3 }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(shape(result.part)).toEqual(['p:Hea', 'sdt', 'p:ding']);
    expect(result.effect.split?.from).toBe(firstParagraphId(part));
  });

  test('a bookmark the op creates in the anchor wraps only the text before the split', () => {
    const part = load('<w:p><w:r><w:t>Heading</w:t></w:r></w:p>');
    const result = applyTreeOp(part, tocOp(part, { splitAt: 3 }));
    if (!result.ok) throw new Error(result.reason);
    const head = bodyOf(result.part).children[0] as OoxmlElement;
    const xml = serializeOoxmlPart({ ...result.part, root: head as never });
    expect(xml).toContain('w:name="_Toc1"');
    expect(xml).toContain('<w:bookmarkEnd');
    const tail = bodyOf(result.part).children.at(-1) as OoxmlElement;
    expect(serializeOoxmlPart({ ...result.part, root: tail as never })).not.toContain('bookmark');
  });

  test('refuses an offset the split refuses, before anything changes', () => {
    const part = load('<w:p><w:r><w:t>abc</w:t></w:r></w:p>');
    expect(validateTreeOp(part, tocOp(part, { splitAt: 4 }))).toBe('offset-out-of-range');
    expect(applyTreeOp(part, tocOp(part, { splitAt: -1 })).ok).toBe(false);
  });

  test('refuses a split of a paragraph outside the body', () => {
    const part = load(
      '<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>' +
        '<w:tr><w:tc><w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/>'
    );
    const cell = (bodyOf(part).children[0] as OoxmlElement).children
      .filter((child) => child.kind !== 'textValue')
      .at(-1) as OoxmlElement;
    const paragraph = (cell.children.at(-1) as OoxmlElement).children.find(
      (child) => child.kind === 'paragraph'
    )!;
    const op = tocOp(part, {
      beforeParagraphId: paragraph.id,
      splitAt: 2,
      entries: [],
      bookmarksToCreate: [],
    });
    expect(validateTreeOp(part, op)).toBe('not-a-block');
    expect(applyTreeOp(part, op).ok).toBe(false);
  });
});
