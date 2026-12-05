// Each new comment (ECMA-376 Part 1, 17.13.4.2, `CT_Comment`) writes its own `w15:commentEx`
// record, so a comment on the exact range of another never reads back as its reply.

import { expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import {
  TreeDocumentStore,
  collectReviewItems,
  commentsExtendedPartNameOf,
  relationshipsOf,
  threadStateOfPart,
  writeOoxmlPackage,
  type OoxmlNode,
  type OoxmlPackage,
} from '../index.ts';
import { addComment } from '../store/comment-writes.ts';
import { deleteCommentThread } from '../package/comment-lifecycle.ts';
import { W, W14, W15, loadCommentFixture } from './comment-lifecycle-test-support.ts';

function storeOf(pkg: OoxmlPackage): TreeDocumentStore {
  return new TreeDocumentStore(pkg, pkg.mainDocumentPart);
}

function firstParagraphId(store: TreeDocumentStore): string {
  let found: string | undefined;
  const visit = (node: OoxmlNode): void => {
    if (found || node.kind === 'textValue') return;
    if (node.kind === 'paragraph') found = node.id;
    else for (const child of node.children) visit(child);
  };
  visit(store.part.root);
  if (!found) throw new Error('no paragraph');
  return found;
}

/** Each comment as [id, parent id or null]. */
function threads(pkg: OoxmlPackage): [string, string | null][] {
  const items = collectReviewItems({
    storyPart: pkg.parts.get(pkg.mainDocumentPart)!,
    commentsPart: pkg.parts.get('/word/comments.xml'),
    commentsExtendedPart: pkg.parts.get(commentsExtendedPartNameOf(pkg, pkg.mainDocumentPart)),
  });
  return items.flatMap((item) =>
    item.kind === 'comment' ? [[item.id, item.parentId ?? null] as [string, string | null]] : []
  );
}

const comments = (body: string) =>
  `<w:comments xmlns:w="${W}" xmlns:w14="${W14}">${body}</w:comments>`;
const record = (id: string, paraId: string) =>
  `<w:comment w:id="${id}" w:author="Ada"><w:p w14:paraId="${paraId}"><w:r><w:t>c${id}</w:t></w:r></w:p></w:comment>`;

test('a new comment on the range of a legacy thread starts its own; the legacy thread stays', () => {
  // Two comments on the same word and no commentsExtended.xml: the second reads as a reply.
  const store = storeOf(
    loadCommentFixture({
      body:
        '<w:p><w:commentRangeStart w:id="1"/><w:commentRangeStart w:id="2"/>' +
        '<w:r><w:t>Alpha</w:t></w:r><w:commentRangeEnd w:id="2"/><w:commentRangeEnd w:id="1"/>' +
        '<w:r><w:commentReference w:id="1"/></w:r><w:r><w:commentReference w:id="2"/></w:r></w:p>',
      comments: comments(record('1', '11111111') + record('2', '22222222')),
    })
  );
  expect(threads(store.package)).toEqual([
    ['1', null],
    ['2', '1'],
  ]);
  const added = addComment(store, {
    anchor: { paragraphId: firstParagraphId(store), start: 0, end: 5 },
    author: 'Ada',
    text: 'new',
  });
  if (!added.ok) throw new Error(String(added.reason));
  expect(threads(store.package)).toEqual([
    ['1', null],
    ['2', '1'],
    [added.commentId, null],
  ]);
});

test('a comments-related thread part takes the record without a second relationship', () => {
  const store = storeOf(
    loadCommentFixture({
      body: '<w:p><w:r><w:t>Alpha</w:t></w:r></w:p>',
      comments: comments(''),
      extended: `<w15:commentsEx xmlns:w15="${W15}"/>`,
      extendedFrom: 'comments',
    })
  );
  const added = addComment(store, {
    anchor: { paragraphId: firstParagraphId(store), start: 0, end: 5 },
    author: 'Ada',
    text: 'new',
  });
  expect(added.ok).toBe(true);
  const parts = [...store.package.parts.keys()].filter((name) =>
    name.endsWith('commentsExtended.xml')
  );
  expect(parts).toEqual(['/word/commentsExtended.xml']);
  expect([...threadStateOfPart(store.package.parts.get(parts[0]!)!).values()]).toEqual([
    { done: false },
  ]);
  const storyRels = relationshipsOf(store.package, store.package.mainDocumentPart);
  expect(storyRels.some((rel) => rel.rawTarget.includes('commentsExtended'))).toBe(false);
});

test('deleting the only new comment exports no thread part', () => {
  const store = storeOf(
    loadCommentFixture({ body: '<w:p><w:r><w:t>Alpha</w:t></w:r></w:p>', comments: comments('') })
  );
  const added = addComment(store, {
    anchor: { paragraphId: firstParagraphId(store), start: 0, end: 5 },
    author: 'Ada',
    text: 'new',
  });
  if (!added.ok) throw new Error(String(added.reason));
  expect(store.package.parts.has('/word/commentsExtended.xml')).toBe(true);
  const deleted = deleteCommentThread(store.package, added.commentId);
  if (!deleted) throw new Error('delete refused');
  const files = unzipSync(writeOoxmlPackage(deleted));
  expect(files['word/commentsExtended.xml']).toBeUndefined();
  expect(files['word/comments.xml']).toBeUndefined();
});

function addOnAlpha(store: TreeDocumentStore) {
  const added = addComment(store, {
    anchor: { paragraphId: firstParagraphId(store), start: 0, end: 5 },
    author: 'Ada',
    text: 'new',
  });
  if (!added.ok) throw new Error(String(added.reason));
  return added;
}

const extendedRelationships = (pkg: OoxmlPackage) =>
  relationshipsOf(pkg, pkg.mainDocumentPart).filter((rel) =>
    rel.type.endsWith('/commentsExtended')
  );

const STALE_RECORD = `<w15:commentsEx xmlns:w15="${W15}"><w15:commentEx w15:paraId="0A0A0A0A" w15:done="1"/></w15:commentsEx>`;

for (const [label, contentType] of [
  ['a thread part', undefined],
  ['a part of another type', 'application/xml'],
] as const) {
  test(`${label} at the conventional name that no relationship reaches is left alone`, () => {
    const store = storeOf(
      loadCommentFixture({
        body: '<w:p><w:r><w:t>Alpha</w:t></w:r></w:p>',
        comments: comments(''),
        extended: STALE_RECORD,
        extendedFrom: 'nowhere',
        ...(contentType === undefined ? {} : { extendedContentType: contentType }),
      })
    );
    addOnAlpha(store);
    // The new record goes to a new part, and only that part gets a relationship.
    const rels = extendedRelationships(store.package);
    expect(rels.map((rel) => rel.rawTarget)).toEqual(['commentsExtended1.xml']);
    const fresh = store.package.parts.get('/word/commentsExtended1.xml')!;
    expect([...threadStateOfPart(fresh).values()]).toEqual([{ done: false }]);
    const files = unzipSync(writeOoxmlPackage(store.package));
    expect(strFromU8(files['word/commentsExtended.xml']!)).toContain('w15:paraId="0A0A0A0A"');
  });
}

test('a related part at the conventional name keeps exactly one relationship', () => {
  const store = storeOf(
    loadCommentFixture({
      body: '<w:p><w:r><w:t>Alpha</w:t></w:r></w:p>',
      comments: comments(''),
      extended: `<w15:commentsEx xmlns:w15="${W15}"/>`,
    })
  );
  addOnAlpha(store);
  addOnAlpha(store);
  expect(extendedRelationships(store.package)).toHaveLength(1);
  const part = store.package.parts.get('/word/commentsExtended.xml')!;
  expect(threadStateOfPart(part).size).toBe(2);
});

test('a comment in a header story writes its thread record too', () => {
  const pkg = loadCommentFixture({
    body: '<w:p><w:r><w:t>Body</w:t></w:r></w:p>',
    comments: comments(''),
    header: '<w:p><w:r><w:t>Alpha</w:t></w:r></w:p>',
  });
  const store = new TreeDocumentStore(pkg, '/word/header1.xml');
  addOnAlpha(store);
  expect(extendedRelationships(store.package)).toHaveLength(1);
  const part = store.package.parts.get('/word/commentsExtended.xml')!;
  expect([...threadStateOfPart(part).values()]).toEqual([{ done: false }]);
});

const commentsRelationships = (pkg: OoxmlPackage) =>
  relationshipsOf(pkg, pkg.mainDocumentPart).filter((rel) => rel.type.endsWith('/comments'));

test('a part of another type at the comments name is left alone; the comment goes beside it', () => {
  const store = storeOf(
    loadCommentFixture({
      body: '<w:p><w:r><w:t>Alpha</w:t></w:r></w:p>',
      comments: '<data>not comments</data>',
      commentsContentType: 'application/xml',
      commentsFrom: 'nowhere',
    })
  );
  const added = addOnAlpha(store);
  expect(commentsRelationships(store.package).map((rel) => rel.rawTarget)).toEqual([
    'comments1.xml',
  ]);
  const files = unzipSync(writeOoxmlPackage(store.package));
  expect(strFromU8(files['word/comments.xml']!)).toBe('<data>not comments</data>');
  expect(strFromU8(files['word/comments1.xml']!)).toContain(`w:id="${added.commentId}"`);
});

/** The comment markers of the first paragraph, as `start:id`, `end:id` and `ref:id`, in order. */
function markerOrder(store: TreeDocumentStore): string[] {
  const order: string[] = [];
  const idOf = (node: OoxmlNode) =>
    node.kind === 'textValue'
      ? '?'
      : (node.attributes.find((attribute) => attribute.localName === 'id')?.value ?? '?');
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'commentRangeStart') order.push(`start:${idOf(node)}`);
    else if (node.kind === 'commentRangeEnd') order.push(`end:${idOf(node)}`);
    else if (node.kind === 'commentReference') order.push(`ref:${idOf(node)}`);
    else for (const child of node.children) visit(child);
  };
  visit(store.part.root);
  return order;
}

test('a reply keeps its markers beside its thread, before a later comment on the same range', () => {
  // Consumers read every comment between a parent's markers and its reply's as that thread.
  const store = storeOf(
    loadCommentFixture({
      body: '<w:p><w:r><w:t>Alpha</w:t></w:r></w:p>',
      comments: comments(''),
    })
  );
  const parent = addOnAlpha(store).commentId;
  const other = addOnAlpha(store).commentId;
  const reply = (text: string) => {
    const added = addComment(store, {
      anchor: { paragraphId: firstParagraphId(store), start: 0, end: 5 },
      author: 'Ada',
      text,
      replyToCommentId: parent,
    });
    if (!added.ok) throw new Error(String(added.reason));
    return added.commentId;
  };
  const first = reply('first reply');
  const second = reply('second reply');
  const [p, o, r1, r2] = [parent, other, first, second];
  expect(markerOrder(store)).toEqual([
    `start:${p}`,
    `start:${r1}`,
    `start:${r2}`,
    `start:${o}`,
    `end:${o}`,
    `end:${r2}`,
    `end:${r1}`,
    `end:${p}`,
    `ref:${p}`,
    `ref:${r1}`,
    `ref:${r2}`,
    `ref:${o}`,
  ]);
  expect(threads(store.package)).toEqual([
    [p, null],
    [o, null],
    [r1, p],
    [r2, p],
  ]);
});

test('a reply joins its thread when each end marker is followed by its reference', () => {
  // Other producers write `end:N ref:N` pairs. The reply still goes inside its parent only.
  const store = storeOf(
    loadCommentFixture({
      body:
        '<w:p><w:commentRangeStart w:id="1"/><w:commentRangeStart w:id="2"/>' +
        '<w:r><w:t>Alpha</w:t></w:r><w:commentRangeEnd w:id="2"/>' +
        '<w:r><w:commentReference w:id="2"/></w:r><w:commentRangeEnd w:id="1"/>' +
        '<w:r><w:commentReference w:id="1"/></w:r></w:p>',
      comments: comments(record('1', '11111111') + record('2', '22222222')),
      extended:
        `<w15:commentsEx xmlns:w15="${W15}"><w15:commentEx w15:paraId="11111111" w15:done="0"/>` +
        '<w15:commentEx w15:paraId="22222222" w15:done="0"/></w15:commentsEx>',
    })
  );
  const added = addComment(store, {
    anchor: { paragraphId: firstParagraphId(store), start: 0, end: 5 },
    author: 'Ada',
    text: 'reply',
    replyToCommentId: '1',
  });
  if (!added.ok) throw new Error(String(added.reason));
  const r = added.commentId;
  expect(markerOrder(store)).toEqual([
    'start:1',
    `start:${r}`,
    'start:2',
    'end:2',
    'ref:2',
    `end:${r}`,
    'end:1',
    'ref:1',
    `ref:${r}`,
  ]);
});

test('an insertCommentMarker op with a malformed thread is refused', () => {
  const store = storeOf(
    loadCommentFixture({ body: '<w:p><w:r><w:t>Alpha</w:t></w:r></w:p>', comments: comments('') })
  );
  for (const threadCommentIds of [7, 'abc', ['x'], [1]]) {
    const result = store.transact((tx) =>
      tx.apply({
        op: 'insertCommentMarker',
        paragraphId: firstParagraphId(store),
        offset: 0,
        commentId: '5',
        marker: 'start',
        threadCommentIds: threadCommentIds as unknown as readonly string[],
      })
    );
    expect(result.ok ? 'applied' : result.reason).toBe('invalid-property-value');
  }
});
