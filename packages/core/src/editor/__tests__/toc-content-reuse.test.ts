import { expect, test } from 'bun:test';
import { withFieldResultsMode } from '../../store/package/field-result-mode.ts';
import { findNode } from '../../store/package/ooxml-edit.ts';
import { readOoxmlPart, type OoxmlPart } from '../../store/package/ooxml-tree.ts';
import { tocContentKey } from '../../store/package/toc-content-key.ts';
import { detectBodyTocs } from '../../store/package/toc-detect.ts';
import { applyTreeOp } from '../../store/store/tree-ops.ts';
import { rangesForToc, tocParagraphIdSet, tocParagraphRanges } from '../surface-toc-ranges.ts';

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const toc = (entry: string) =>
  '<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TOC </w:instrText>' +
  '<w:fldChar w:fldCharType="separate"/></w:r></w:p>' +
  `<w:p>${entry}</w:p><w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`;
const control = (entry: string) =>
  `<w:sdt><w:sdtPr/><w:sdtContent>${toc(entry)}</w:sdtContent></w:sdt>`;

function documentOf(tables: string): OoxmlPart {
  const result = readOoxmlPart(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      `<w:body><w:p>${run('Outside')}</w:p>${tables}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!result.ok) throw Error(result.reason);
  findNode(result.part, result.part.root.id);
  return result.part;
}

function outside(part: OoxmlPart, split: boolean) {
  const body = part.root.children[0]!;
  if (body.kind !== 'body') throw Error('Expected body');
  const paragraphId = body.children[0]!.id;
  const result = applyTreeOp(
    part,
    split
      ? { op: 'splitParagraph', paragraphId, offset: 2 }
      : { op: 'insertText', paragraphId, offset: 1, text: '!' }
  );
  if (!result.ok) throw Error(result.reason);
  return result.part;
}

test('reuse the same complete range sets across outside text edits and paragraph splits', () => {
  const part = documentOf(control(run('One')) + control(run('Two')));
  const ranges = tocParagraphRanges(part);
  const second = detectBodyTocs(part)[1]!.id;
  const group = rangesForToc(part, second);
  const ids = tocParagraphIdSet(part);
  expect(group).toHaveLength(3);
  const typed = outside(part, false);
  const split = outside(typed, true);
  for (const edited of [typed, split, part]) {
    expect(tocParagraphRanges(edited)).toBe(ranges);
    expect(rangesForToc(edited, second)).toBe(group);
    expect(tocParagraphIdSet(edited)).toBe(ids);
  }
  const edit = applyTreeOp(split, {
    op: 'insertText',
    paragraphId: group[1]!.paragraphId,
    offset: 1,
    text: '++',
  });
  if (!edit.ok) throw Error(edit.reason);
  expect(tocParagraphRanges(edit.part)).not.toBe(ranges);
  expect(rangesForToc(edit.part, second)[1]!.length).toBe(5);
  expect(rangesForToc(part, second)[1]!.length).toBe(3);
});

test('bare fields, ambiguous ids and reordered controls do not reuse protected ranges', () => {
  const mixed = documentOf(control(run('One')) + toc(run('Bare')));
  expect(tocContentKey(mixed)).toBe(mixed);
  const part = documentOf(control(run('One')) + control(run('Longer')));
  const ranges = tocParagraphRanges(part);
  const body = part.root.children[0]!;
  if (body.kind !== 'body') throw Error('Expected body');
  const [outside, first, second] = body.children;
  const changed = (children: typeof body.children) => {
    const next = { ...part, root: { ...part.root, children: [{ ...body, children }] } };
    findNode(next, next.root.id);
    return next;
  };
  const duplicate = changed([outside!, first!, second!, first!]);
  expect(tocContentKey(duplicate)).toBe(duplicate);
  const reversed = changed([outside!, second!, first!]);
  expect(tocParagraphRanges(reversed)).not.toBe(ranges);
  expect(tocParagraphRanges(reversed)[1]!.length).toBe(6);
  expect(ranges[1]!.length).toBe(3);
});

test('field result modes have independent offsets in the same control', () => {
  const part = documentOf(
    control(`<w:fldSimple w:instr=" QUOTE abc ">${run('Value')}</w:fldSimple>`)
  );
  const atomic = tocParagraphRanges(part);
  expect(atomic[1]!.length).toBe(1);
  const editable = withFieldResultsMode('editable', () => tocParagraphRanges(part));
  expect(editable[1]!.length).toBe(5);
  expect(tocParagraphRanges(part)).toBe(atomic);
});
