// A queue kept across an edit equals the queue derived from scratch.

import { expect, test } from 'bun:test';
import { collectRevisionSites, hasRevisionSite } from '../store/tree-op-revisions.ts';
import { carryBodyRevisionItems } from '../store/review-reads.ts';
import { repositionTextReviews } from '../store/review-text-change.ts';
import { reviewItemsAfterNewRun } from '../store/review-block-patch.ts';
import { revisionSiteNodeIdsOf } from '../store/review-items.ts';
import { applyTreeOp, collectReviewItems, readOoxmlPart, revisionItemsOf } from '../index.ts';
import type { OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { createExportReviewDerivationScope } from '../store/review-export-derivation.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

type Element = Exclude<OoxmlNode, { kind: 'textValue' }>;

function read(name: string, body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name,
    contentType: 'application/xml',
  });
  if (!result.ok) throw new Error('read');
  return result.part;
}

const bodyOf = (part: OoxmlPart) => part.root.children[0] as Element;

function withBlock(part: OoxmlPart, index: number, block: OoxmlNode): OoxmlPart {
  const blocks = [...bodyOf(part).children];
  blocks[index] = block;
  const body = { ...bodyOf(part), children: blocks } as OoxmlNode;
  return { ...part, root: { ...part.root, children: [body] } as OoxmlPart['root'] };
}

function fresh(part: OoxmlPart): string {
  const items = createExportReviewDerivationScope().collectReviewItems({
    storyPart: part,
  } as never);
  return JSON.stringify(items.filter((item) => item.kind === 'revision'));
}

const source = read(
  '/word/document.xml',
  `<w:p><w:r><w:rPr><w:i/><w:rPrChange w:id="1" w:author="Ada"><w:rPr/></w:rPrChange></w:rPr><w:t>styled</w:t></w:r></w:p>` +
    `<w:p><w:r><w:t>plain </w:t></w:r><w:ins w:id="2" w:author="Ada"><w:r><w:t>added</w:t></w:r></w:ins></w:p>`
);
const extra = bodyOf(
  read(
    '/word/extra.xml',
    `<w:p><w:bookmarkStart w:id="9" w:name="b"/><w:r><w:rPr><w:b/></w:rPr></w:r></w:p>`
  )
);

test('a zero-length marker added to a paragraph keeps an equal queue', () => {
  let part = source;
  revisionItemsOf(part);
  const paragraph = bodyOf(part).children[1] as Element;
  const marker = (extra.children[0] as Element).children[0]!;
  part = withBlock(part, 1, {
    ...paragraph,
    children: [marker, ...paragraph.children],
  } as OoxmlNode);
  expect(JSON.stringify(revisionItemsOf(part))).toBe(fresh(part));
});

test('properties around an unchanged formatting record are read again', () => {
  let part = source;
  revisionItemsOf(part);
  const paragraph = bodyOf(part).children[0] as Element;
  const run = paragraph.children[0] as Element;
  const properties = run.children[0] as Element;
  const record = properties.children[1]!;
  const bold = ((extra.children[0] as Element).children[1] as Element).children[0] as Element;
  const restyled = { ...properties, children: [bold.children[0]!, record] } as OoxmlNode;
  const newRun = { ...run, children: [restyled, ...run.children.slice(1)] } as OoxmlNode;
  part = withBlock(part, 0, { ...paragraph, children: [newRun] } as OoxmlNode);
  const items = revisionItemsOf(part);
  expect(JSON.stringify(items)).toBe(fresh(part));
  expect(JSON.stringify(items)).toContain('bold');
});

// Leave enough independent decisions on both sides to exercise the block patch.
const padding = (id: number) =>
  Array.from(
    { length: 36 },
    (_, i) => `<w:p><w:ins w:id="${id + i}" w:author="Ada"><w:r><w:t>a</w:t></w:r></w:ins></w:p>`
  ).join('');
const mark = (id: number) =>
  `<w:p><w:pPr><w:rPr><w:del w:id="${id}" w:author="Ada"/></w:rPr></w:pPr></w:p>`;

function typeAtStart(part: OoxmlPart, paragraphId: string, tracked: boolean) {
  const result = applyTreeOp(part, {
    op: 'insertText',
    paragraphId,
    offset: 0,
    text: '𐍈',
    ...(tracked ? { revision: { author: 'Ada', date: '2026-01-01T00:00:00Z' } } : {}),
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

function verifyFresh(part: OoxmlPart) {
  const actual = collectReviewItems({ storyPart: part });
  const expected = createExportReviewDerivationScope().collectReviewItems({ storyPart: part });
  expect(actual).toEqual(expected);
  expect(actual.map(revisionSiteNodeIdsOf)).toEqual(expected.map(revisionSiteNodeIdsOf));
}

for (const tracked of [false, true]) {
  test(`typing after a nested deletion keeps every revision site (tracked=${tracked})`, () => {
    // Another author's w:ins (CT_RunTrackChange, ECMA-376 Part 1
    // §17.13.5.18) holds a w:del (§17.13.5.14). The paragraph mark
    // (w:ins, CT_TrackChange, §17.13.5.20) joins the insertion.
    const part = read(
      '/word/document.xml',
      padding(100) +
        '<w:p><w:pPr><w:rPr><w:ins w:id="1" w:author="Lee"/></w:rPr></w:pPr>' +
        '<w:ins w:id="2" w:author="Lee"><w:del w:id="3" w:author="Bo"><w:r><w:delText>old</w:delText></w:r></w:del>' +
        '<w:r><w:t>next</w:t></w:r></w:ins></w:p>' +
        padding(200)
    );
    const before = revisionItemsOf(part);
    const paragraphId = bodyOf(part).children[36]!.id;
    const result = applyTreeOp(part, {
      op: 'insertText',
      paragraphId,
      offset: 3,
      text: '𐍈',
      ...(tracked ? { revision: { author: 'Ada', date: '2026-01-01T00:00:00Z' } } : {}),
    });
    if (!result.ok) throw new Error(result.reason);
    const after = result.part;
    // The part queue follows the source. The combined queue also orders
    // the cards by range. Check both, including hidden site identities.
    const raw = revisionItemsOf(after);
    verifyFresh(after);
    const patch = tracked
      ? reviewItemsAfterNewRun(part, after, before, revisionItemsOf)
      : repositionTextReviews(part, after, paragraphId, before);
    expect(patch?.[0]).toBe(before[0]);
    expect(patch?.at(-1)).toBe(before.at(-1));
    expect(patch).toEqual(raw);
    expect(patch?.map(revisionSiteNodeIdsOf)).toEqual(raw.map(revisionSiteNodeIdsOf));
    const deletion = patch?.find((item) => item.revisionKind === 'delete');
    expect(deletion?.ranges[0]?.end.offset).toBe(3);
    if (!tracked) expect(patch?.some((item) => item.text === 'old𐍈next\n')).toBe(true);
  });

  test(`typing then moving to a new paragraph preserves hidden formatting (tracked=${tracked})`, () => {
    const part = read(
      '/word/document.xml',
      padding(100) +
        '<w:p><w:r><w:rPr><w:rPrChange w:id="1" w:author="Ada"><w:rPr/></w:rPrChange></w:rPr>' +
        '<w:t>unchanged</w:t></w:r></w:p><w:p/>' +
        padding(200)
    );
    const paragraphId = bodyOf(part).children[36]!.id;
    const first = typeAtStart(part, paragraphId, tracked);
    const before = revisionItemsOf(first);
    expect(before.length).toBeGreaterThan(72);
    const next = applyTreeOp(first, {
      op: 'insertText',
      paragraphId,
      offset: 2,
      text: 'abc',
      ...(tracked ? { revision: { author: 'Ada', date: '2026-01-01T00:00:00Z' } } : {}),
    });
    if (!next.ok) throw new Error(next.reason);
    const shifted = repositionTextReviews(first, next.part, paragraphId, before);
    expect(shifted).not.toBeNull();
    carryBodyRevisionItems(first, next.part, paragraphId);
    const second = typeAtStart(next.part, bodyOf(part).children[37]!.id, tracked);
    verifyFresh(second);
    expect(revisionItemsOf(next.part)).toEqual(shifted);
    verifyFresh(next.part);
  });

  test(`the first character splits a decision across paragraph marks (tracked=${tracked})`, () => {
    const part = read(
      '/word/document.xml',
      padding(100) + mark(1) + mark(2) + mark(3) + mark(4) + mark(5) + padding(200)
    );
    const before = revisionItemsOf(part);
    const after = typeAtStart(part, bodyOf(part).children[38]!.id, tracked);
    const updated = revisionItemsOf(after);
    expect(updated.length).toBeGreaterThan(before.length);
    verifyFresh(after);
    const patch = reviewItemsAfterNewRun(part, after, before, revisionItemsOf);
    expect(patch).toEqual(updated);
    expect(patch?.[0]).toBe(before[0]);
    expect(patch?.at(-1)).toBe(before.at(-1));
  });

  test(`a row group keeps its other cells and following decisions (tracked=${tracked})`, () => {
    const row = (id: number) =>
      `<w:tr><w:trPr><w:ins w:id="${id}" w:author="Ada"/></w:trPr>` +
      '<w:tc><w:p/></w:tc><w:tc><w:p><w:r><w:t>next</w:t></w:r></w:p></w:tc></w:tr>';
    const part = read(
      '/word/document.xml',
      padding(100) + '<w:tbl>' + row(1) + row(2) + '</w:tbl>' + padding(200)
    );
    const before = revisionItemsOf(part);
    const item = before.find((item) => item.revisionKind === 'structural')!;
    const after = typeAtStart(part, item.ranges[2]!.start.paragraphId, tracked);
    verifyFresh(after);
    const patch = reviewItemsAfterNewRun(part, after, before, revisionItemsOf);
    expect(patch?.find((item) => item.revisionKind === 'structural')?.text).toBe('\nnext\n𐍈\nnext');
  });
}

test('a repeated revision id outside the paragraph group requires a full read', () => {
  const part = read(
    '/word/document.xml',
    padding(100) + mark(1) + mark(2) + mark(3) + padding(100)
  );
  const before = revisionItemsOf(part);
  const after = typeAtStart(part, bodyOf(part).children[37]!.id, true);
  expect(reviewItemsAfterNewRun(part, after, before, revisionItemsOf)).toBeUndefined();
  verifyFresh(after);
});

for (const marker of [
  '<w:bookmarkStart w:id="7" w:name="start"/><w:bookmarkEnd w:id="7"/>',
  '<w:proofErr w:type="spellStart"/><w:proofErr w:type="spellEnd"/>',
  '<w:permStart w:id="7" w:edGrp="everyone"/><w:permEnd w:id="7"/>',
])
  test(`a new tracked run joins the preceding paragraph mark across ${marker}`, () => {
    const part = read(
      '/word/document.xml',
      padding(100) +
        '<w:p><w:pPr><w:rPr><w:ins w:id="1" w:author="Ada"/></w:rPr></w:pPr></w:p>' +
        marker +
        '<w:p/>' +
        mark(2) +
        padding(200)
    );
    revisionItemsOf(part);
    const after = typeAtStart(part, bodyOf(part).children[39]!.id, true);
    verifyFresh(after);
  });

test('a presence check leaves the complete list of decisions available', () => {
  const paragraph =
    '<w:p>' +
    [1, 2, 3]
      .map((id) => `<w:ins w:id="${id}" w:author="Ada"><w:r><w:t>a</w:t></w:r></w:ins>`)
      .join('') +
    '</w:p>';
  const part = read(
    '/word/document.xml',
    '<w:tbl><w:tr><w:tc>' + paragraph + '</w:tc></w:tr></w:tbl>'
  );
  expect(hasRevisionSite(part)).toBe(true);
  expect(collectRevisionSites(part)).toHaveLength(3);
  expect(hasRevisionSite(part)).toBe(true);
  verifyFresh(part);
  expect(hasRevisionSite(read('/word/document.xml', '<w:p/>'))).toBe(false);
});

test('move ranges count even when no run carries a revision', () => {
  const part = read(
    '/word/document.xml',
    '<w:p><w:moveFromRangeStart w:id="1" w:name="move" w:author="Ada" w:date="2026-01-01T00:00:00Z"/>' +
      '<w:r><w:t>a</w:t></w:r><w:moveFromRangeEnd w:id="1"/></w:p>'
  );
  expect(hasRevisionSite(part)).toBe(true);
  expect(collectRevisionSites(part)).toHaveLength(1);
});
