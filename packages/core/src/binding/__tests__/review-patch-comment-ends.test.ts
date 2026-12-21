// The local review patch reads the ends of each comment in the edited paragraph again from that
// paragraph's comment markers (`w:commentRangeStart`, `CT_MarkupRange`, ECMA-376 Part 1
// §17.13.4.4, and `w:commentRangeEnd`, §17.13.4.3). The oracle is a full derivation over an
// untouched copy of the edited tree. Comments sit at unique offsets and many share one span
// (replies, stated or inferred), which is where a per-comment scan of the markers cost most.

import { describe, expect, spyOn, test } from 'bun:test';
import * as commentReads from '../../store/store/comment-reads.ts';
import { patchLocalReviewItems } from '../review-patch.ts';
import {
  bodyStoryRoot,
  collectReviewItems,
  findNode,
  paragraphOrderOfPart,
  readOoxmlPart,
  revisionItemsOf,
  reviewItemKey,
  storyParagraphs,
  type OoxmlNode,
  type OoxmlPart,
  type ReviewItem,
} from '../../store/index.ts';
import { applyTreeOp } from '../../store/store/tree-op-apply.ts';
import type { TreeDocOp } from '../../store/store/tree-op-types.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const W15 = 'http://schemas.microsoft.com/office/word/2012/wordml';
const STAMP = 'w:author="Ada" w:date="2026-03-01T10:00:00Z"';
const ADA = { author: 'Ada', date: '2026-03-01T10:00:00Z' };

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const start = (id: number) => `<w:commentRangeStart w:id="${id}"/>`;
const end = (id: number) => `<w:commentRangeEnd w:id="${id}"/>`;
const reference = (id: number) => `<w:r><w:commentReference w:id="${id}"/></w:r>`;
const paraId = (id: number) => (0x10000000 + id).toString(16).toUpperCase();

function parse(xml: string, name: string, contentType: string): OoxmlPart {
  const result = readOoxmlPart(xml, { name, contentType });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

interface Fixture {
  readonly part: OoxmlPart;
  readonly commentsPart: OoxmlPart;
  readonly commentsExtendedPart: OoxmlPart;
}

/**
 * Six paragraphs. The second holds comments at their own offsets and `shared` comments on one
 * span: the first half a stated thread (`w15:paraIdParent`), the rest replies inferred from the
 * coincident range. One comment runs from the third paragraph into the fourth, and one answers
 * a tracked insertion in the fourth.
 */
function fixture(shared: number, unique = 2, duplicateStart = false): Fixture {
  const ids: number[] = [];
  let sharedStarts = '';
  let sharedEnds = '';
  for (let at = 0; at < shared; at += 1) {
    const id = 100 + at;
    ids.push(id);
    sharedStarts += start(id);
    sharedEnds += end(id);
  }
  let uniques = '';
  for (let at = 0; at < unique; at += 1) {
    const id = 10_000 + at;
    ids.push(id);
    uniques += `${start(id)}${run(`u${at}`)}${end(id)}${run(' ')}`;
  }
  ids.push(0, 1, 2);
  const body =
    `<w:p>${run('Plain intro text')}</w:p>` +
    `<w:p>${run('AAA ')}${start(0)}${duplicateStart ? start(0) : ''}${run('BBB')}${end(0)}${reference(0)}` +
    `${run(' CCC ')}${sharedStarts}${run('shared span')}${sharedEnds}${run(' ')}${uniques}${run('end')}</w:p>` +
    `<w:p>${run('Start ')}${start(1)}${run('spans')}</w:p>` +
    `<w:p>${run('into')}${end(1)}${reference(1)}${run(' Keep ')}${start(2)}<w:ins w:id="9000" ${STAMP}>${run('added')}</w:ins>${end(2)}${reference(2)}${run(' tail')}</w:p>` +
    `<w:p>${run('Before ')}<w:del w:id="9001" ${STAMP}><w:r><w:delText>gone</w:delText></w:r></w:del>${run(' after')}</w:p>` +
    `<w:p>${run('Closing text')}</w:p>`;
  const comments = ids
    .map(
      (id) =>
        `<w:comment w:id="${id}" w:author="Grace" w:date="2026-03-02T10:00:00Z"><w:p w14:paraId="${paraId(id)}">${run(`c${id}`)}</w:p></w:comment>`
    )
    .join('');
  const stated = ids
    .filter((id) => id >= 100 && id < 100 + Math.ceil(shared / 2))
    .map(
      (id) =>
        `<w15:commentEx w15:paraId="${paraId(id)}"${id > 100 ? ` w15:paraIdParent="${paraId(id - 1)}"` : ''} w15:done="0"/>`
    )
    .join('');
  return commentFixture(body, comments, stated);
}

function commentFixture(body: string, comments: string, stated = ''): Fixture {
  return {
    part: parse(
      `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`,
      '/word/document.xml',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
    ),
    commentsPart: parse(
      `<w:comments xmlns:w="${W}" xmlns:w14="${W14}">${comments}</w:comments>`,
      '/word/comments.xml',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml'
    ),
    commentsExtendedPart: parse(
      `<w15:commentsEx xmlns:w15="${W15}">${stated}</w15:commentsEx>`,
      '/word/commentsExtended.xml',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml'
    ),
  };
}

function threadFixture(body: string, ids: readonly number[]): Fixture {
  const comments = ids
    .map((id) => `<w:comment w:id="${id}" ${STAMP}><w:p>${run(`c${id}`)}</w:p></w:comment>`)
    .join('');
  return commentFixture(body, comments);
}

function paragraphIds(part: OoxmlPart): string[] {
  const body = bodyStoryRoot(part);
  return body ? storyParagraphs(body).map((node) => node.id) : [];
}

/** The same tree, every node a new object: no cache can answer for it. */
function cold(part: OoxmlPart): OoxmlPart {
  return { ...part, root: JSON.parse(JSON.stringify(part.root)) as OoxmlNode };
}

function derive(fx: Fixture, part: OoxmlPart): ReviewItem[] {
  return collectReviewItems({
    storyPart: part,
    commentsPart: fx.commentsPart,
    commentsExtendedPart: fx.commentsExtendedPart,
  });
}

function apply(part: OoxmlPart, op: TreeDocOp): OoxmlPart {
  const result = applyTreeOp(part, op);
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return result.part;
}

function patch(cached: readonly ReviewItem[], part: OoxmlPart, paragraphId: string) {
  const paragraph = findNode(part, paragraphId)!;
  return patchLocalReviewItems(
    cached,
    paragraphOrderOfPart(part),
    paragraphId,
    revisionItemsOf({ ...part, root: paragraph }),
    (items) => items,
    part
  );
}

/** Each card's key, place, and thread, in queue order. */
function shape(items: readonly ReviewItem[]): string[] {
  return items.map((item) =>
    item.kind === 'comment'
      ? `${reviewItemKey(item)}|${JSON.stringify(item.range)}|${item.parentId ?? ''}|${item.parentRevisionId ?? ''}|${item.replyIds.join(',')}|${item.orphaned}`
      : `${reviewItemKey(item)}|${JSON.stringify(item.kind === 'revision' ? item.ranges : null)}|${item.kind === 'revision' ? (item.replyIds ?? []).join(',') : ''}`
  );
}

const touches = (item: ReviewItem, paragraphId: string): boolean => {
  const ranges = item.kind === 'revision' ? item.ranges : item.range ? [item.range] : [];
  return ranges.some(
    (range) => range.start.paragraphId === paragraphId || range.end.paragraphId === paragraphId
  );
};

/** Edits at the start, inside, between, and after the markers of each paragraph. */
function edits(part: OoxmlPart): { readonly index: number; readonly op: TreeDocOp }[] {
  const ids = paragraphIds(part);
  const at = (index: number, offset: number, revision?: typeof ADA) => ({
    index,
    op: { op: 'insertText', paragraphId: ids[index]!, offset, text: 'xy', revision } as TreeDocOp,
  });
  const cut = (index: number, from: number, to: number, revision?: typeof ADA) => ({
    index,
    op: { op: 'deleteText', paragraphId: ids[index]!, start: from, end: to, revision } as TreeDocOp,
  });
  return [
    at(1, 0),
    at(1, 5),
    at(1, 7),
    at(1, 12),
    at(1, 16),
    at(1, 20),
    at(1, 5, ADA),
    at(1, 14, ADA),
    cut(1, 0, 2),
    cut(1, 4, 6),
    cut(1, 7, 12),
    cut(1, 12, 14, ADA),
    at(2, 0),
    at(2, 7),
    cut(2, 6, 8),
    at(3, 0),
    at(3, 4),
    at(3, 11),
    at(3, 13),
    at(3, 3, ADA),
    // Removes the text of the tracked insertion the comment answers: its card goes.
    cut(3, 10, 15),
    at(4, 0),
    cut(4, 0, 3),
    at(4, 3, ADA),
    at(0, 3),
  ];
}

describe('patchLocalReviewItems reads comment ends from the edited paragraph', () => {
  for (const [label, shared, unique] of [
    ['unique positions only', 0, 6],
    ['repeated positions only', 12, 0],
    ['unique and repeated positions', 12, 6],
    ['many repeated positions', 400, 40],
  ] as const) {
    test(`matches a fresh derivation after each edit: ${label}`, () => {
      const fx = fixture(shared, unique);
      for (const { index, op } of edits(fx.part)) {
        const cached = derive(fx, fx.part);
        const after = apply(fx.part, op);
        const paragraphId = paragraphIds(after)[index]!;
        const patched = patch(cached, after, paragraphId);
        expect(patched).not.toBeNull();
        expect(shape(patched!)).toEqual(shape(derive(fx, cold(after))));
        // A card the edit did not reach is the same object it was.
        const before = new Map(cached.map((item) => [reviewItemKey(item), item]));
        for (const item of patched!) {
          if (touches(item, paragraphId) || item.kind !== 'revision') continue;
          expect(item).toBe(before.get(reviewItemKey(item))!);
        }
      }
    });
  }

  for (const [shared, unique] of [
    [4, 0],
    [0, 40],
    [400, 40],
  ] as const) {
    test(`review marker read limits for ${shared} shared and ${unique} separate ranges`, () => {
      const fx = fixture(shared, unique);
      const paragraphId = paragraphIds(fx.part)[1]!;
      const cached = derive(fx, fx.part);
      const after = apply(fx.part, { op: 'insertText', paragraphId, offset: 0, text: 'xy' });
      const expected = shape(derive(fx, cold(after)));
      // Each pair contributes two entries. The fixed range around BBB contributes two more.
      const limit = 2 * (1 + shared + unique);
      let visits = 0;
      const read = commentReads.commentMarkersOfParagraph;
      const markers = spyOn(commentReads, 'commentMarkersOfParagraph').mockImplementation(
        (paragraph) =>
          new Proxy(read(paragraph), {
            get(points, key, receiver) {
              if (typeof key === 'string' && /^\d+$/.test(key)) visits++;
              return Reflect.get(points, key, receiver);
            },
          })
      );
      try {
        const updated = patch(cached, after, paragraphId);
        expect(updated).not.toBeNull();
        expect(shape(updated!)).toEqual(expected);
        expect(markers).toHaveBeenCalledTimes(1);
        expect(visits, 'binding.commentEnds: remappedComments must read each marker once').toBe(
          limit
        );
      } finally {
        markers.mockRestore();
      }
    });
  }

  test('carries the edits of several paragraphs one after another', () => {
    const fx = fixture(20, 4);
    let part = fx.part;
    let cached: readonly ReviewItem[] = derive(fx, part);
    for (const { index, op } of edits(fx.part)) {
      part = apply(part, op);
      const patched = patch(cached, part, paragraphIds(part)[index]!);
      expect(patched).not.toBeNull();
      expect(shape(patched!)).toEqual(shape(derive(fx, cold(part))));
      cached = patched!;
    }
  });

  test('keeps the cached queue when no card moved', () => {
    const fx = fixture(12, 3);
    const cached = derive(fx, fx.part);
    const ids = paragraphIds(fx.part);
    const text = 'AAA BBB CCC shared span u0 u1 u2 end';
    const after = apply(fx.part, {
      op: 'insertText',
      paragraphId: ids[1]!,
      offset: text.length,
      text: '!',
    });
    expect(patch(cached, after, ids[1]!)).toBe(cached);
  });

  test('keeps every comment the edit did not move as the same object', () => {
    const fx = fixture(12, 3);
    const cached = derive(fx, fx.part);
    const ids = paragraphIds(fx.part);
    // Typing after the shared span moves only the comments at their own offsets.
    const after = apply(fx.part, { op: 'insertText', paragraphId: ids[1]!, offset: 24, text: 'z' });
    const patched = patch(cached, after, ids[1]!)!;
    expect(shape(patched)).toEqual(shape(derive(fx, cold(after))));
    const moved = new Set(['10000', '10001', '10002']);
    const before = new Map(cached.map((item) => [reviewItemKey(item), item]));
    for (const item of patched) {
      if (item.kind !== 'comment') continue;
      if (moved.has(item.id)) expect(item).not.toBe(before.get(reviewItemKey(item))!);
      else expect(item).toBe(before.get(reviewItemKey(item))!);
    }
  });

  test('falls back when an edit brings two comments to one start', () => {
    // `comments.xml` lists the shared-span comments before comment 0, so the derivation puts
    // them first once they start where comment 0 starts. The queue does not carry that order.
    const fx = fixture(4, 2);
    const cached = derive(fx, fx.part);
    const ids = paragraphIds(fx.part);
    const after = apply(fx.part, { op: 'deleteText', paragraphId: ids[1]!, start: 4, end: 12 });
    expect(patch(cached, after, ids[1]!)).toBeNull();
    // Comments that already shared a start keep their order through a later edit.
    const fresh = derive(fx, cold(after));
    const typed = apply(after, { op: 'insertText', paragraphId: ids[1]!, offset: 0, text: 'x' });
    const patched = patch(fresh, typed, ids[1]!);
    expect(patched).not.toBeNull();
    expect(shape(patched!)).toEqual(shape(derive(fx, cold(typed))));
  });

  // The range of 2 lies between 0 and 1 in the queue. Only 0 and 1 can become replies.
  for (const across of [false, true]) {
    test(`refreshes inferred replies when ends meet ${across ? 'across paragraphs' : 'within a paragraph'}`, () => {
      const fx = threadFixture(
        `<w:p>${run('intro')}${start(0)}${start(2)}${start(1)}${run('a')}${end(2)}` +
          (across ? '</w:p><w:p>' : '') +
          `${run('bb')}${end(1)}${run('cc')}${end(0)}${run('tail')}</w:p>`,
        [0, 2, 1]
      );
      const paragraphId = paragraphIds(fx.part)[across ? 1 : 0]!;
      const cached = derive(fx, fx.part);
      const from = across ? 2 : 8;
      const after = apply(fx.part, { op: 'deleteText', paragraphId, start: from, end: from + 2 });
      expect(cached[0]).toMatchObject({ id: '0', replyIds: [] });
      const fresh = derive(fx, cold(after));
      expect(fresh[0]).toMatchObject({ id: '0', replyIds: ['1'] });
      expect(fresh[2]).toMatchObject({ id: '1', parentId: '0' });
      expect(patch(cached, after, paragraphId)).toBeNull();
      // Undo separates the spans. Their former inferred links must disappear too.
      expect(patch(fresh, fx.part, paragraphId)).toBeNull();
    });
  }

  test('drops inferred links when both comments collapse to empty ranges', () => {
    const fx = threadFixture(
      `<w:p>${run('intro')}${start(0)}${start(1)}${run('abc')}${end(1)}${end(0)}${run('tail')}</w:p>`,
      [0, 1]
    );
    const paragraphId = paragraphIds(fx.part)[0]!;
    const cached = derive(fx, fx.part);
    const after = apply(fx.part, { op: 'deleteText', paragraphId, start: 5, end: 8 });
    const fresh = derive(fx, cold(after));
    expect(cached[0]).toMatchObject({ id: '0', replyIds: ['1'] });
    expect(fresh[0]).toMatchObject({ id: '0', replyIds: [] });
    expect(patch(cached, after, paragraphId)).toBeNull();
    expect(patch(fresh, fx.part, paragraphId)).toBeNull();
  });

  for (const [label, target] of [
    ['the edited paragraph', 0],
    ['another paragraph', 1],
  ] as const) {
    test(`keeps the reply order for a grouped change after typing in ${label}`, () => {
      const deletion = (id: number) =>
        `${start(id)}<w:del w:id="${9000 + id}" ${STAMP}><w:r><w:delText>abc</w:delText></w:r></w:del>${end(id)}`;
      const fx = threadFixture(
        `<w:p>${run('a')}${deletion(0)}${run('gap')}${deletion(1)}${run('tail')}</w:p><w:p>${run('Second paragraph')}</w:p>`,
        [1, 0]
      );
      const paragraphId = paragraphIds(fx.part)[0]!;
      const before = derive(fx, fx.part);
      const after = apply(fx.part, { op: 'deleteText', paragraphId, start: 4, end: 7 });
      const fresh = derive(fx, cold(after));
      expect(fresh[0]).toMatchObject({ kind: 'revision', replyIds: ['1', '0'] });
      const result = patch(before, after, paragraphId);
      expect(result).toBeNull();

      // Only the join loses the authored order. Later keys must reuse it.
      const typedId = paragraphIds(after)[target]!;
      let part = after;
      let queue: readonly ReviewItem[] = fresh;
      for (const text of ['X', 'Y', 'Z']) {
        part = apply(part, { op: 'insertText', paragraphId: typedId, offset: 0, text });
        const next = patch(queue, part, typedId);
        expect(next).not.toBeNull();
        expect(shape(next!)).toEqual(shape(derive(fx, cold(part))));
        if (target === 1) expect(next).toBe(queue);
        queue = next!;
      }
    });
  }

  test('keeps reply order when tracked Backspace adds another range to a deletion', () => {
    const deletion = (id: number) =>
      `${start(id)}<w:del w:id="${9000 + id}" ${STAMP}><w:r><w:delText>abc</w:delText></w:r></w:del>${end(id)}`;
    const fx = threadFixture(
      `<w:p>${run('prefix')}${deletion(0)}${deletion(1)}${run('tail')}</w:p>`,
      [1, 0]
    );
    const paragraphId = paragraphIds(fx.part)[0]!;
    let part = fx.part;
    let queue: readonly ReviewItem[] = derive(fx, part);
    for (const end of [6, 5, 4]) {
      part = apply(part, { op: 'deleteText', paragraphId, start: end - 1, end, revision: ADA });
      const fresh = derive(fx, cold(part));
      expect(fresh[0]).toMatchObject({ kind: 'revision', replyIds: ['1', '0'] });
      expect(fresh[0]!.id).not.toBe(queue[0]!.id);
      const next = patch(queue, part, paragraphId);
      expect(next).not.toBeNull();
      expect(shape(next!)).toEqual(shape(fresh));
      queue = next!;
    }
  });

  test('falls back when a comment marker in the paragraph repeats', () => {
    const fx = fixture(4, 2, true);
    const cached = derive(fx, fx.part);
    const ids = paragraphIds(fx.part);
    const after = apply(fx.part, { op: 'insertText', paragraphId: ids[1]!, offset: 0, text: 'x' });
    expect(patch(cached, after, ids[1]!)).toBeNull();
  });

  test('falls back when a cached comment has lost its marker in the paragraph', () => {
    const fx = fixture(4, 2);
    const cached = derive(fx, fx.part);
    const ids = paragraphIds(fx.part);
    const after = apply(fx.part, { op: 'insertText', paragraphId: ids[1]!, offset: 0, text: 'x' });
    const stale = cached.map((item) =>
      item.kind === 'comment' && item.id === '0' ? { ...item, id: 'missing' } : item
    );
    expect(patch(stale, after, ids[1]!)).toBeNull();
    // Only the end that sits in the paragraph is read again: the other end must still match.
    const crossing = cached.find((item) => item.kind === 'comment' && item.id === '1')!;
    expect(crossing.kind === 'comment' && crossing.range?.end.paragraphId).toBe(ids[3]!);
    const startOnly = apply(fx.part, {
      op: 'insertText',
      paragraphId: ids[3]!,
      offset: 0,
      text: 'x',
    });
    const renamed = cached.map((item) =>
      item.kind === 'comment' && item.id === '1' ? { ...item, id: 'missing' } : item
    );
    expect(patch(renamed, startOnly, ids[3]!)).toBeNull();
  });

  test('falls back when a cached comment in the paragraph is orphaned', () => {
    const fx = fixture(4, 2);
    const cached = derive(fx, fx.part);
    const ids = paragraphIds(fx.part);
    const after = apply(fx.part, { op: 'insertText', paragraphId: ids[1]!, offset: 0, text: 'x' });
    const orphaned = cached.map((item) =>
      item.kind === 'comment' && item.id === '0' ? { ...item, orphaned: true } : item
    );
    expect(patch(orphaned, after, ids[1]!)).toBeNull();
  });
});
