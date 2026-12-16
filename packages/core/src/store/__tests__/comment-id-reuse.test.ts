// A new comment must not take the `@w:id` or `w14:paraId` of a deleted comment under an actor.
//
// ECMA-376 Part 1, 17.13.4.2 (`comment`, `CT_Comment`): `@w:id` (`ST_DecimalNumber`,
// Part 1, 17.18.10) is a unique identifier for the annotation. `w14:paraId` and `w15:commentEx` are
// extensions with no ECMA-376 subclause. Under collaboration, a deleted comment comes back on
// undo, so its ids are still in use. The new comment's `w14:paraId` is seeded from its id, so a
// reused id also gives two `w15:commentEx` entries one key.

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { readOoxmlPackage, writeOoxmlPackage } from '../package/ooxml-package.ts';
import {
  ACTOR_ID_STRIPE,
  MAX_DECIMAL_ID,
  actorStripe,
  runWithTransactionActor,
} from '../package/actor-scoped-ids.ts';
import { addPackageComment, deletePackageComments } from '../store/comment-package-write.ts';
import { nextCommentId, runWithRetiredCommentIds } from '../store/comment-id-mint.ts';
import { TreePackageStore } from '../store/tree-package-store.ts';
import type { OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const COMMENTS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments';
const COMMENTS_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml';
const ACTOR = 'ada';

function documentBytes(comments?: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        (comments === undefined
          ? ''
          : `<Override PartName="/word/comments.xml" ContentType="${COMMENTS_TYPE}"/>`) +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    ...(comments === undefined
      ? {}
      : {
          'word/_rels/document.xml.rels': strToU8(
            `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${COMMENTS_REL}" Target="comments.xml"/></Relationships>`
          ),
          'word/comments.xml': strToU8(`<w:comments xmlns:w="${W}">${comments}</w:comments>`),
        }),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>Hello world</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`
    ),
  });
}

function openStore(comments?: string): TreePackageStore {
  const loaded = readOoxmlPackage(documentBytes(comments));
  if (!loaded.ok) throw new Error(loaded.reason);
  const main = loaded.package.parts.get(loaded.package.mainDocumentPart);
  if (!main) throw new Error('missing main part');
  return new TreePackageStore(loaded.package, main);
}

function firstParagraphId(part: OoxmlPart): string {
  let found: string | null = null;
  const visit = (node: OoxmlNode): void => {
    if (found !== null || node.kind === 'textValue') return;
    if (node.kind === 'paragraph') found = node.id;
    for (const child of node.children) visit(child);
  };
  visit(part.root);
  if (found === null) throw new Error('no paragraph');
  return found;
}

/** `[w:id, w14:paraId of the last paragraph]` of every comment in the comments part. */
function commentIdentities(store: TreePackageStore): Array<[string, string | null]> {
  const part = store.currentPackage().parts.get('/word/comments.xml');
  if (!part) return [];
  const result: Array<[string, string | null]> = [];
  const attr = (node: OoxmlNode, ns: string, name: string) =>
    node.kind === 'textValue'
      ? undefined
      : node.attributes.find((a) => a.namespaceUri === ns && a.localName === name)?.value;
  for (const comment of part.root.children) {
    if (comment.kind !== 'comment') continue;
    const paragraphs = comment.children.filter((child) => child.kind === 'paragraph');
    const last = paragraphs[paragraphs.length - 1];
    result.push([attr(comment, W, 'id') ?? '', last ? (attr(last, W14, 'paraId') ?? null) : null]);
  }
  return result;
}

function add(store: TreePackageStore, text: string, actorId?: string): string {
  const result = addPackageComment(store, {
    anchor: { paragraphId: firstParagraphId(store.bodyStore().part), start: 0, end: 5 },
    author: 'Ada',
    text,
    ...(actorId === undefined ? {} : { actorId }),
  });
  if (!result.ok) throw new Error(`add refused: ${result.reason}`);
  return result.commentId;
}

describe('nextCommentId with retired ids', () => {
  const stripe = actorStripe(ACTOR);
  const part = (ids: number[]) => {
    const loaded = readOoxmlPackage(
      documentBytes(
        ids.map((id) => `<w:comment w:id="${id}" w:author="Ada"><w:p/></w:comment>`).join('')
      )
    );
    if (!loaded.ok) throw new Error(loaded.reason);
    return loaded.package.parts.get('/word/comments.xml');
  };

  test('mints above a retired id of the stripe, and does not change the set', () => {
    const retired = new Set([String(stripe + 2 * ACTOR_ID_STRIPE)]);
    const id = runWithRetiredCommentIds(retired, () => nextCommentId(part([stripe, 7]), ACTOR));
    expect(id).toBe(String(stripe + 3 * ACTOR_ID_STRIPE));
    expect([...retired]).toEqual([String(stripe + 2 * ACTOR_ID_STRIPE)]);
  });

  test('ignores retired ids of other stripes', () => {
    const id = runWithRetiredCommentIds(new Set([String(stripe + 1)]), () =>
      nextCommentId(part([]), ACTOR)
    );
    expect(id).toBe(String(stripe));
  });

  test('past the stripe ceiling, takes the lowest stripe id that is neither live nor retired', () => {
    const top = stripe + Math.floor((MAX_DECIMAL_ID - stripe) / ACTOR_ID_STRIPE) * ACTOR_ID_STRIPE;
    const retired = new Set([String(top), String(stripe + ACTOR_ID_STRIPE)]);
    const id = runWithRetiredCommentIds(retired, () => nextCommentId(part([stripe]), ACTOR));
    expect(id).toBe(String(stripe + 2 * ACTOR_ID_STRIPE));
  });

  test('without retired ids or without an actor, keeps the previous sequence', () => {
    expect(nextCommentId(part([stripe + ACTOR_ID_STRIPE]), ACTOR)).toBe(String(stripe));
    expect(runWithRetiredCommentIds(new Set(['9']), () => nextCommentId(part([0, 4])))).toBe('5');
  });
});

describe('addPackageComment does not reuse the ids of a deleted comment', () => {
  test('with an actor, a comment added after a delete gets a new id and paraId, and undo restores both', () => {
    const store = openStore();
    const first = add(store, 'first', ACTOR);
    const [[, firstParaId]] = commentIdentities(store) as [[string, string]];
    expect(deletePackageComments(store, [{ commentId: first }])).toBe(true);
    expect(commentIdentities(store)).toEqual([]);

    const second = add(store, 'second', ACTOR);
    expect(second).not.toBe(first);
    const [[, secondParaId]] = commentIdentities(store) as [[string, string]];
    expect(secondParaId).not.toBe(firstParaId);

    // Undo the add and the delete: the deleted comment comes back next to nothing that
    // shares its ids. Then redo both: two comments, two ids, two paraIds.
    expect(store.undo()).not.toBeNull();
    expect(store.undo()).not.toBeNull();
    expect(commentIdentities(store)).toEqual([[first, firstParaId]]);
    expect(store.redo()).not.toBeNull();
    expect(store.redo()).not.toBeNull();
    expect(commentIdentities(store)).toEqual([[second, secondParaId]]);
  });

  test('a delete undone after the new comment was added leaves two distinct identities', () => {
    const store = openStore();
    const first = add(store, 'first', ACTOR);
    expect(deletePackageComments(store, [{ commentId: first }])).toBe(true);
    expect(store.undo()).not.toBeNull();
    const second = add(store, 'second', ACTOR);
    const identities = commentIdentities(store);
    expect(identities.map(([id]) => id).sort()).toEqual([first, second].sort());
    expect(new Set(identities.map(([, paraId]) => paraId)).size).toBe(2);
  });

  test('a loaded id of the stripe that is deleted before the first add is not taken again', () => {
    const loadedId = String(actorStripe(ACTOR));
    const store = openStore(`<w:comment w:id="${loadedId}" w:author="Ada"><w:p/></w:comment>`);
    expect(deletePackageComments(store, [{ commentId: loadedId }])).toBe(true);
    expect(commentIdentities(store)).toEqual([]);
    const added = add(store, 'after the delete', ACTOR);
    expect(added).toBe(String(actorStripe(ACTOR) + ACTOR_ID_STRIPE));
    expect(store.undo()).not.toBeNull();
    expect(store.undo()).not.toBeNull();
    expect(commentIdentities(store).map(([id]) => id)).toEqual([loadedId]);
  });

  test('the actor of the open transaction counts, as on the server host', () => {
    const loadedId = String(actorStripe(ACTOR));
    const store = openStore(`<w:comment w:id="${loadedId}" w:author="Ada"><w:p/></w:comment>`);
    expect(deletePackageComments(store, [{ commentId: loadedId }])).toBe(true);
    const added = runWithTransactionActor(ACTOR, () => add(store, 'server'));
    expect(added).toBe(String(actorStripe(ACTOR) + ACTOR_ID_STRIPE));
  });

  test('a refused add does not hold the id it would have taken', () => {
    const store = openStore();
    const refused = addPackageComment(store, {
      anchor: { paragraphId: firstParagraphId(store.bodyStore().part), start: 0, end: 5 },
      author: 'Ada',
      text: 'reply to nothing',
      replyToCommentId: '999',
      actorId: ACTOR,
    });
    expect(refused.ok).toBe(false);
    expect(add(store, 'first', ACTOR)).toBe(String(actorStripe(ACTOR)));
  });

  test('a solo document keeps the dense sequence and its loaded ids', () => {
    const store = openStore('<w:comment w:id="3" w:author="Ada"><w:p/></w:comment>');
    const added = add(store, 'solo');
    expect(added).toBe('4');
    expect(deletePackageComments(store, [{ commentId: added }])).toBe(true);
    expect(add(store, 'solo again')).toBe('4');
    const reopened = readOoxmlPackage(writeOoxmlPackage(store.currentPackage()));
    expect(reopened.ok).toBe(true);
    expect(commentIdentities(store).map(([id]) => id)).toEqual(['3', '4']);
  });
});
