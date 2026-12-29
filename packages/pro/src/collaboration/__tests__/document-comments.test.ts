/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Comment writes must replicate the body markers AND the comments part.
//
// A journal that carried only `commentRangeStart` / `commentReference` would leave a peer
// with anchors that name a comment the package does not hold. That is a corrupt document
// produced silently, which this suite refuses to treat as convergence.

import { afterEach, describe, expect, test } from 'bun:test';
import { interruptUndo } from './history-interruption.ts';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  addPackageComment,
  commentsExtendedPartNameOf,
  deletePackageComments,
  normalizeParagraphIdentity,
  readOoxmlPackage,
  partNameKey,
  relsPartNameFor,
  relationshipsOf,
  resolveContentTypeOf,
  setPackageCommentResolved,
  threadStateOfPart,
  TreePackageStore,
  type OoxmlNode,
  type OoxmlPackage,
  type StoryScope,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import { createCollaborationDocumentPort } from '@docx-editor.dev/core/collaboration/replication';
import {
  createDocumentCollaboration,
  type DocumentCollaborationHandle,
} from '../document-session.ts';
import { readCollaborationDocument } from '../document-read.ts';
import { W15_NAMESPACE_URI } from '../document/materialize-part-members.ts';
import { PACKAGE_ATTRIBUTES_KEY, namespaceIdOf, parseAttributeMapKey } from '../document/schema.ts';
import { findText, nodeText, packageFingerprint, saveReopenDigest } from './document-support.ts';
import { recordsOf } from './room-records-support.ts';

const DOCUMENT_ID = 'comment-replication-room';
const BODY: StoryScope = { kind: 'body' };
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const COMMENTS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments';
const COMMENTS_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml';
const COMMENTS_PART = '/word/comments.xml';

function documentBytes(body: string, extras?: { comments?: string }): Uint8Array {
  const types =
    `<Types xmlns="${CT}">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    (extras?.comments === undefined
      ? ''
      : `<Override PartName="${COMMENTS_PART}" ContentType="${COMMENTS_TYPE}"/>`) +
    '</Types>';
  const documentRels =
    extras?.comments === undefined
      ? undefined
      : `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rId1" Type="${COMMENTS_REL}" Target="comments.xml"/>` +
        '</Relationships>';
  return zipSync({
    '[Content_Types].xml': strToU8(types),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    ...(documentRels === undefined
      ? {}
      : { 'word/_rels/document.xml.rels': strToU8(documentRels) }),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`
    ),
    ...(extras?.comments === undefined ? {} : { 'word/comments.xml': strToU8(extras.comments) }),
  });
}

const EMPTY = documentBytes(
  '<w:p><w:r><w:t>Alpha</w:t></w:r></w:p><w:p><w:r><w:t>Bravo</w:t></w:r></w:p>'
);

// A comment loaded from the file, with no `commentsExtended.xml` record.
const LOADED_COMMENT = documentBytes(
  '<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>Alpha</w:t></w:r><w:commentRangeEnd w:id="0"/>' +
    '<w:r><w:commentReference w:id="0"/></w:r></w:p><w:p><w:r><w:t>Bravo</w:t></w:r></w:p>',
  {
    comments: `<w:comments xmlns:w="${W}"><w:comment w:id="0" w:author="Alice"><w:p><w:r><w:t>alice remark</w:t></w:r></w:p></w:comment></w:comments>`,
  }
);

const WITH_COMMENTS = documentBytes(
  '<w:p><w:r><w:t>Alpha</w:t></w:r></w:p><w:p><w:r><w:t>Bravo</w:t></w:r></w:p>',
  { comments: `<w:comments xmlns:w="${W}"/>` }
);

interface Peer {
  readonly ydoc: Y.Doc;
  readonly awareness: Awareness;
  readonly room: DocumentCollaborationHandle;
  readonly store: TreePackageStore;
  readonly port: ReturnType<typeof createCollaborationDocumentPort>;
  readonly detach: () => void;
}

const opened: Peer[] = [];
const relays: (() => void)[] = [];
const wires = new WeakMap<Peer, Relay>();

afterEach(() => {
  for (const stop of relays.splice(0)) stop();
  for (const peer of opened.splice(0)) {
    peer.detach();
    peer.room.destroy();
    peer.awareness.destroy();
    peer.ydoc.destroy();
  }
});

function storeFrom(bytes: Uint8Array): TreePackageStore {
  const loaded = readOoxmlPackage(bytes);
  if (!loaded.ok) throw new Error(loaded.reason);
  const main = loaded.package.parts.get(loaded.package.mainDocumentPart);
  if (!main) throw new Error('no main part');
  return new TreePackageStore(loaded.package, normalizeParagraphIdentity(main));
}

async function createPeer(bytes: Uint8Array, name: string): Promise<Peer> {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: DOCUMENT_ID,
    identity: { actorId: name, name },
    bootstrap: { kind: 'create', document: bytes },
  });
  return attachPeer(ydoc, awareness, room);
}

async function joinPeer(host: Peer, name: string): Promise<Peer> {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(host.ydoc), 'join');
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: DOCUMENT_ID,
    identity: { actorId: name, name },
    bootstrap: { kind: 'join', timeoutMs: 5_000 },
  });
  const peer = attachPeer(ydoc, awareness, room);
  wires.set(peer, relay(host, peer));
  return peer;
}

function attachPeer(ydoc: Y.Doc, awareness: Awareness, room: DocumentCollaborationHandle): Peer {
  const store = storeFrom(room.document);
  const port = createCollaborationDocumentPort(store, { documentId: DOCUMENT_ID });
  const detach = room.session.attach(port);
  const peer: Peer = { ydoc, awareness, room, store, port, detach };
  opened.push(peer);
  return peer;
}

interface Relay {
  pause(): void;
  resume(): void;
}

function relay(left: Peer, right: Peer): Relay {
  let paused = false;
  const held: { readonly target: Y.Doc; readonly update: Uint8Array }[] = [];
  const forward = (target: Y.Doc) => (update: Uint8Array, origin: unknown) => {
    if (origin === 'relay') return;
    if (paused) {
      held.push({ target, update });
      return;
    }
    Y.applyUpdate(target, update, 'relay');
  };
  const onLeft = forward(right.ydoc);
  const onRight = forward(left.ydoc);
  left.ydoc.on('update', onLeft);
  right.ydoc.on('update', onRight);
  relays.push(() => {
    left.ydoc.off('update', onLeft);
    right.ydoc.off('update', onRight);
  });
  return {
    pause: () => {
      paused = true;
    },
    resume: () => {
      paused = false;
      for (const { target, update } of held.splice(0)) Y.applyUpdate(target, update, 'relay');
    },
  };
}

async function pair(bytes: Uint8Array): Promise<{ alice: Peer; bob: Peer }> {
  const alice = await createPeer(bytes, 'alice');
  const bob = await joinPeer(alice, 'bob');
  return { alice, bob };
}

function packageOf(peer: Peer): OoxmlPackage {
  return peer.store.currentPackage();
}

function expectConverged(left: Peer, right: Peer): void {
  expect(packageFingerprint(packageOf(right))).toBe(packageFingerprint(packageOf(left)));
  expect(saveReopenDigest(packageOf(right))).toEqual(saveReopenDigest(packageOf(left)));
}

function wmlId(node: OoxmlNode): string | undefined {
  if (node.kind === 'textValue') return undefined;
  for (const entry of node.attributes) {
    if (entry.localName === 'id' && entry.namespaceUri === W) return entry.value;
  }
  return undefined;
}

function walk(node: OoxmlNode, visit: (node: OoxmlNode) => void): void {
  visit(node);
  if (node.kind === 'textValue') return;
  for (const child of node.children) walk(child, visit);
}

function markerIds(
  pkg: OoxmlPackage,
  kind: 'commentRangeStart' | 'commentRangeEnd' | 'commentReference'
): string[] {
  const ids: string[] = [];
  const part = pkg.parts.get(pkg.mainDocumentPart);
  if (!part) return ids;
  walk(part.root, (node) => {
    if (node.kind === kind) {
      const id = wmlId(node);
      if (id !== undefined) ids.push(id);
    }
  });
  return ids;
}

function commentTextOf(pkg: OoxmlPackage, commentId: string): string | null {
  const part = pkg.parts.get(COMMENTS_PART);
  if (!part) return null;
  let text: string | null = null;
  walk(part.root, (node) => {
    if (node.kind !== 'comment' || wmlId(node) !== commentId) return;
    const chunks: string[] = [];
    walk(node, (child) => {
      if (child.kind === 'textValue') chunks.push(child.value);
    });
    text = chunks.join('');
  });
  return text;
}

function commentsRelationship(pkg: OoxmlPackage): boolean {
  const owner = pkg.mainDocumentPart;
  if (relationshipsOf(pkg, owner).some((record) => record.type === COMMENTS_REL)) return true;
  const rels = pkg.parts.get(relsPartNameFor(owner));
  if (!rels) return false;
  let found = false;
  walk(rels.root, (node) => {
    if (node.kind === 'textValue') return;
    if (node.localName !== 'Relationship') return;
    found ||= node.attributes.some(
      (attribute) => attribute.localName === 'Type' && attribute.value === COMMENTS_REL
    );
  });
  return found;
}

function paragraphIdAt(peer: Peer, index: number): string {
  const paragraphs: string[] = [];
  walk(peer.store.bodyStore().part.root, (node) => {
    if (node.kind === 'paragraph') paragraphs.push(node.id);
  });
  const id = paragraphs[index];
  if (!id) throw new Error(`no paragraph at ${index}`);
  return id;
}

function apply(peer: Peer, ops: readonly TreeDocOp[]): void {
  const result = peer.store.transact(BODY, (context) => {
    for (const op of ops) context.apply(op);
  });
  if (!result.ok) throw new Error(result.detail ?? result.reason);
  peer.port.flushPendingJournals();
}

function addCommentOn(peer: Peer, paragraphIndex: number, text: string, author: string): string {
  const result = addPackageComment(
    peer.store,
    {
      anchor: { paragraphId: paragraphIdAt(peer, paragraphIndex), start: 0, end: 5 },
      author,
      text,
      actorId: peer.room.session.identity.actorId,
    },
    BODY
  );
  if (!result.ok) throw new Error(String(result.reason));
  peer.port.flushPendingJournals();
  return result.commentId;
}

function expectCommentOnPeer(peer: Peer, commentId: string, text: string): void {
  const pkg = packageOf(peer);
  expect(markerIds(pkg, 'commentRangeStart')).toContain(commentId);
  expect(markerIds(pkg, 'commentRangeEnd')).toContain(commentId);
  expect(markerIds(pkg, 'commentReference')).toContain(commentId);
  expect(pkg.parts.has(COMMENTS_PART)).toBe(true);
  expect(commentTextOf(pkg, commentId)).toBe(text);
  expect(commentsRelationship(pkg)).toBe(true);
  expect(resolveContentTypeOf(pkg, COMMENTS_PART)).toBe(COMMENTS_TYPE);
}

describe('adding a comment replicates the comments part, not only the story markers', () => {
  test('a receiving peer gets markers, comments.xml, the relationship and the override', async () => {
    const { alice, bob } = await pair(EMPTY);
    expect(packageOf(alice).parts.has(COMMENTS_PART)).toBe(false);
    const commentId = addCommentOn(alice, 0, 'alice remark', 'Alice');
    expectCommentOnPeer(alice, commentId, 'alice remark');
    expect(alice.room.session.status()).toBe('ready');
    expect(bob.room.session.status()).toBe('ready');
    expectCommentOnPeer(bob, commentId, 'alice remark');
    expectConverged(alice, bob);
  });

  test('a receiving peer also gets a comment appended to an existing comments.xml', async () => {
    const { alice, bob } = await pair(WITH_COMMENTS);
    const commentId = addCommentOn(alice, 0, 'on existing part', 'Alice');
    expectCommentOnPeer(alice, commentId, 'on existing part');
    expectCommentOnPeer(bob, commentId, 'on existing part');
    expectConverged(alice, bob);
  });

  test('concurrent adds on a document with no comments.xml both survive with distinct ids', async () => {
    const { alice, bob } = await pair(EMPTY);
    const wire = wires.get(bob);
    if (!wire) throw new Error('peer has no relay');
    wire.pause();
    const aliceId = addCommentOn(alice, 0, 'from alice', 'Alice');
    const bobId = addCommentOn(bob, 1, 'from bob', 'Bob');
    expect(aliceId).not.toBe(bobId);
    wire.resume();
    alice.port.flushPendingJournals();
    bob.port.flushPendingJournals();
    expectCommentOnPeer(alice, aliceId, 'from alice');
    expectCommentOnPeer(alice, bobId, 'from bob');
    expectCommentOnPeer(bob, aliceId, 'from alice');
    expectCommentOnPeer(bob, bobId, 'from bob');
    const starts = markerIds(packageOf(alice), 'commentRangeStart');
    expect(new Set(starts).size).toBe(2);
    // Both peers created the thread part at once; it merges to one record per comment.
    expect(doneStates(alice)).toEqual([false, false]);
    expect(doneStates(bob)).toEqual([false, false]);
    expectConverged(alice, bob);
  });

  test('deleting a comment the other peer created with its own part removes it from shared state', async () => {
    // Both peers create the first comment, so both mint the comments part. One part root wins;
    // the other's comment shows by adoption under it. Deleting that comment must tombstone it,
    // or the adoption shows it again on every replica and in a fresh read of shared state.
    for (const deleter of ['alice', 'bob'] as const) {
      const { alice, bob } = await pair(EMPTY);
      const wire = wires.get(bob);
      if (!wire) throw new Error('peer has no relay');
      wire.pause();
      const aliceId = addCommentOn(alice, 0, 'from alice', 'Alice');
      const bobId = addCommentOn(bob, 1, 'from bob', 'Bob');
      wire.resume();
      alice.port.flushPendingJournals();
      bob.port.flushPendingJournals();
      const [actor, target] = deleter === 'alice' ? [alice, bobId] : [bob, aliceId];
      expect(deletePackageComments(actor.store, [{ commentId: target }])).toBe(true);
      actor.port.flushPendingJournals();
      for (const peer of [alice, bob]) {
        expect(commentTextOf(packageOf(peer), target)).toBe(null);
        expect(markerIds(packageOf(peer), 'commentReference')).not.toContain(target);
      }
      const cold = readOoxmlPackage(readCollaborationDocument(actor.ydoc));
      if (!cold.ok) throw new Error(cold.reason);
      expect(commentTextOf(cold.package, target)).toBe(null);
      expectConverged(alice, bob);
    }
  });

  test('concurrent adds onto an existing comments.xml both survive with distinct ids', async () => {
    const { alice, bob } = await pair(WITH_COMMENTS);
    const wire = wires.get(bob);
    if (!wire) throw new Error('peer has no relay');
    wire.pause();
    const aliceId = addCommentOn(alice, 0, 'from alice', 'Alice');
    const bobId = addCommentOn(bob, 1, 'from bob', 'Bob');
    expect(aliceId).not.toBe(bobId);
    wire.resume();
    alice.port.flushPendingJournals();
    bob.port.flushPendingJournals();
    expectCommentOnPeer(alice, aliceId, 'from alice');
    expectCommentOnPeer(alice, bobId, 'from bob');
    expectCommentOnPeer(bob, aliceId, 'from alice');
    expectCommentOnPeer(bob, bobId, 'from bob');
    expect(new Set(markerIds(packageOf(alice), 'commentRangeStart')).size).toBe(2);
    expectConverged(alice, bob);
  });
});

const COMMENTS_EXTENDED_PART = '/word/commentsExtended.xml';
const COMMENTS_EXTENDED_REL =
  'http://schemas.microsoft.com/office/2011/relationships/commentsExtended';
const COMMENTS_EXTENDED_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml';

function replyOn(peer: Peer, parentId: string, paragraphIndex: number, text: string): string {
  const result = addPackageComment(
    peer.store,
    {
      anchor: { paragraphId: paragraphIdAt(peer, paragraphIndex), start: 0, end: 5 },
      author: 'Alice',
      text,
      replyToCommentId: parentId,
      actorId: peer.room.session.identity.actorId,
    },
    BODY
  );
  if (!result.ok) throw new Error(String(result.reason));
  peer.port.flushPendingJournals();
  return result.commentId;
}

function doneStates(peer: Peer): boolean[] {
  const pkg = packageOf(peer);
  const extendedName = commentsExtendedPartNameOf(pkg, pkg.mainDocumentPart);
  const part = pkg.parts.get(extendedName);
  if (!part) return [];
  return [...threadStateOfPart(part).values()].map((state) => state.done);
}

function expectExtendedOnPeer(peer: Peer, done: boolean): void {
  const pkg = packageOf(peer);
  const extendedName = commentsExtendedPartNameOf(pkg, pkg.mainDocumentPart);
  expect(pkg.parts.has(extendedName)).toBe(true);
  expect(
    relationshipsOf(pkg, pkg.mainDocumentPart).some((r) => r.type === COMMENTS_EXTENDED_REL)
  ).toBe(true);
  expect(resolveContentTypeOf(pkg, extendedName)).toBe(COMMENTS_EXTENDED_TYPE);
  const states = threadStateOfPart(pkg.parts.get(extendedName)!);
  expect([...states.values()].some((state) => state.done === done)).toBe(true);
}

describe('exporting comments created in a room', () => {
  for (const withReply of [false, true]) {
    test(`first comment exports content types and reseeds${withReply ? ' with a reply' : ''}`, async () => {
      const { alice, bob } = await pair(EMPTY);
      const commentId = addCommentOn(alice, 0, 'first remark', 'Alice');
      if (withReply) replyOn(bob, commentId, 0, 'first reply');
      expectConverged(alice, bob);
      for (const peer of [alice, bob]) {
        const bytes = readCollaborationDocument(peer.ydoc);
        const saved = readOoxmlPackage(bytes);
        if (!saved.ok) throw new Error(saved.reason);
        expect(saved.package.contentTypes.overrides.get(partNameKey(COMMENTS_PART))).toBe(
          COMMENTS_TYPE
        );
        // Every new comment writes its thread record, with or without a reply.
        expect(saved.package.contentTypes.overrides.get(partNameKey(COMMENTS_EXTENDED_PART))).toBe(
          COMMENTS_EXTENDED_TYPE
        );
        const fresh = await createPeer(bytes, 'fresh');
        expect(setPackageCommentResolved(fresh.store, commentId, true).ok).toBe(true);
        fresh.port.flushPendingJournals();
        expectExtendedOnPeer(fresh, true);
      }
    });
  }
});

describe('replying to a comment replicates the reply record and thread part', () => {
  test('a receiving peer gets the reply body, markers, and commentsExtended.xml', async () => {
    const { alice, bob } = await pair(EMPTY);
    const parentId = addCommentOn(alice, 0, 'alice remark', 'Alice');
    const replyId = replyOn(alice, parentId, 0, 'alice reply');
    expectCommentOnPeer(bob, parentId, 'alice remark');
    expectCommentOnPeer(bob, replyId, 'alice reply');
    expect(packageOf(bob).parts.has(COMMENTS_EXTENDED_PART)).toBe(true);
    expectConverged(alice, bob);
  });
});

/** Every `w15:paraId` in the thread part, repeats included. */
function threadEntryParaIds(peer: Peer): string[] {
  const pkg = packageOf(peer);
  const part = pkg.parts.get(commentsExtendedPartNameOf(pkg, pkg.mainDocumentPart));
  const ids: string[] = [];
  if (!part) return ids;
  walk(part.root, (node) => {
    if (node.kind === 'textValue' || node.localName !== 'commentEx') return;
    const paraId = node.attributes.find((attribute) => attribute.localName === 'paraId');
    if (paraId) ids.push(paraId.value.toUpperCase());
  });
  return ids;
}

function expectOneEntryEach(...peers: Peer[]): void {
  for (const peer of peers) {
    const ids = threadEntryParaIds(peer);
    expect(new Set(ids).size).toBe(ids.length);
  }
}

describe('first replies written at once', () => {
  test('two peers replying first to one comment leave it one thread entry', async () => {
    const { alice, bob } = await pair(EMPTY);
    const parentId = addCommentOn(alice, 0, 'alice remark', 'Alice');
    const wire = wires.get(bob);
    if (!wire) throw new Error('peer has no relay');
    wire.pause();
    replyOn(alice, parentId, 0, 'alice reply');
    replyOn(bob, parentId, 0, 'bob reply');
    wire.resume();
    alice.port.flushPendingJournals();
    bob.port.flushPendingJournals();
    expectOneEntryEach(alice, bob);
    expect(threadEntryParaIds(alice)).toHaveLength(3);
    expect(setPackageCommentResolved(bob.store, parentId, true).ok).toBe(true);
    bob.port.flushPendingJournals();
    expect(doneStates(alice).every((done) => done)).toBe(true);
    expectConverged(alice, bob);
  });

  test('first replies at once into an existing thread part leave one entry', async () => {
    const { alice, bob } = await pair(EMPTY);
    const earlier = addCommentOn(alice, 0, 'earlier remark', 'Alice');
    replyOn(alice, earlier, 0, 'earlier reply');
    const parentId = addCommentOn(alice, 1, 'alice remark', 'Alice');
    // Each new comment writes its thread entry at once: two comments and one reply.
    expect(threadEntryParaIds(bob)).toHaveLength(3);
    const wire = wires.get(bob);
    if (!wire) throw new Error('peer has no relay');
    wire.pause();
    replyOn(alice, parentId, 1, 'alice reply');
    replyOn(bob, parentId, 1, 'bob reply');
    wire.resume();
    alice.port.flushPendingJournals();
    bob.port.flushPendingJournals();
    expectOneEntryEach(alice, bob);
    expect(threadEntryParaIds(alice)).toHaveLength(5);
    expect(setPackageCommentResolved(bob.store, parentId, true).ok).toBe(true);
    bob.port.flushPendingJournals();
    expect(setPackageCommentResolved(alice.store, earlier, true).ok).toBe(true);
    alice.port.flushPendingJournals();
    expectConverged(alice, bob);
  });

  for (const existingPart of [false, true]) {
    test(`deleting the comment afterwards leaves none of its entries${existingPart ? ' in an existing thread part' : ''}`, async () => {
      const { alice, bob } = await pair(EMPTY);
      if (existingPart) {
        const earlier = addCommentOn(alice, 1, 'earlier remark', 'Alice');
        replyOn(alice, earlier, 1, 'earlier reply');
      }
      // Counted before the comment: a new comment writes its own thread entry at once.
      const entriesBefore = threadEntryParaIds(bob).length;
      const parentId = addCommentOn(alice, 0, 'alice remark', 'Alice');
      const wire = wires.get(bob);
      if (!wire) throw new Error('peer has no relay');
      wire.pause();
      replyOn(alice, parentId, 0, 'alice reply');
      replyOn(bob, parentId, 0, 'bob reply');
      wire.resume();
      alice.port.flushPendingJournals();
      bob.port.flushPendingJournals();
      expect(deletePackageComments(bob.store, [{ commentId: parentId }])).toBe(true);
      bob.port.flushPendingJournals();
      for (const peer of [alice, bob]) {
        expect(commentTextOf(packageOf(peer), parentId)).toBe(null);
        expect(threadEntryParaIds(peer)).toHaveLength(entriesBefore);
      }
      expectConverged(alice, bob);
    });
  }

  test('a thread entry paraId that a peer stored as a number does not stop the room', async () => {
    const { alice, bob } = await pair(EMPTY);
    const parentId = addCommentOn(alice, 0, 'alice remark', 'Alice');
    replyOn(alice, parentId, 0, 'alice reply');
    const attributes = recordsOf(alice).getMap<unknown>(PACKAGE_ATTRIBUTES_KEY);
    const w15 = namespaceIdOf(W15_NAMESPACE_URI);
    const keys = [...attributes.keys()].filter((key) => {
      const parsed = parseAttributeMapKey(key);
      return parsed?.namespaceId === w15 && parsed.localName === 'paraId';
    });
    expect(keys.length).toBeGreaterThan(0);
    recordsOf(alice).transact(() => {
      for (const key of keys) attributes.set(key, 17);
    }, 'peer');
    replyOn(bob, parentId, 0, 'bob reply');
    alice.port.flushPendingJournals();
    bob.port.flushPendingJournals();
    expect(alice.room.session.status()).toBe('ready');
    expect(bob.room.session.status()).toBe('ready');
  });

  test('a resolve and a first reply at once leave the comment one thread entry', async () => {
    const { alice, bob } = await pair(EMPTY);
    const parentId = addCommentOn(alice, 0, 'alice remark', 'Alice');
    const wire = wires.get(bob);
    if (!wire) throw new Error('peer has no relay');
    wire.pause();
    expect(setPackageCommentResolved(alice.store, parentId, true).ok).toBe(true);
    alice.port.flushPendingJournals();
    replyOn(bob, parentId, 0, 'bob reply');
    wire.resume();
    alice.port.flushPendingJournals();
    bob.port.flushPendingJournals();
    expectOneEntryEach(alice, bob);
    expect(setPackageCommentResolved(bob.store, parentId, false).ok).toBe(true);
    bob.port.flushPendingJournals();
    expect(doneStates(alice).some((done) => done)).toBe(false);
    expectConverged(alice, bob);
  });
});

/** End the peer's current undo step, so its next edit undoes on its own. */
function stopCapturing(peer: Peer): void {
  (peer.room.session as unknown as { undoManager: Y.UndoManager }).undoManager.stopCapturing();
}

/** Whether each peer shows the top-level comment as resolved. */
function topLevelDone(peer: Peer): boolean[] {
  const pkg = packageOf(peer);
  const part = pkg.parts.get(commentsExtendedPartNameOf(pkg, pkg.mainDocumentPart));
  if (!part) return [];
  return [...threadStateOfPart(part).values()]
    .filter((state) => state.parentParaId === undefined)
    .map((state) => state.done);
}

describe('concurrent resolves keep their intent', () => {
  for (const resolverIsAlice of [true, false]) {
    test(`a resolve and a first reply at once keep the comment resolved (${resolverIsAlice ? 'host' : 'guest'} resolves)`, async () => {
      const { alice, bob } = await pair(EMPTY);
      const parentId = addCommentOn(alice, 0, 'alice remark', 'Alice');
      const resolver = resolverIsAlice ? alice : bob;
      const replier = resolverIsAlice ? bob : alice;
      const wire = wires.get(bob);
      if (!wire) throw new Error('peer has no relay');
      wire.pause();
      expect(setPackageCommentResolved(resolver.store, parentId, true).ok).toBe(true);
      resolver.port.flushPendingJournals();
      replyOn(replier, parentId, 0, 'reply');
      wire.resume();
      alice.port.flushPendingJournals();
      bob.port.flushPendingJournals();
      expectOneEntryEach(alice, bob);
      for (const peer of [alice, bob]) expect(topLevelDone(peer)).toEqual([true]);
      expect(setPackageCommentResolved(replier.store, parentId, false).ok).toBe(true);
      replier.port.flushPendingJournals();
      for (const peer of [alice, bob]) expect(topLevelDone(peer)).toEqual([false]);
      expectConverged(alice, bob);
    });
  }

  test('a reopen after two resolves at once reopens the comment', async () => {
    const { alice, bob } = await pair(EMPTY);
    const parentId = addCommentOn(alice, 0, 'alice remark', 'Alice');
    const wire = wires.get(bob);
    if (!wire) throw new Error('peer has no relay');
    wire.pause();
    stopCapturing(alice);
    expect(setPackageCommentResolved(alice.store, parentId, true).ok).toBe(true);
    alice.port.flushPendingJournals();
    expect(setPackageCommentResolved(bob.store, parentId, true).ok).toBe(true);
    bob.port.flushPendingJournals();
    wire.resume();
    alice.port.flushPendingJournals();
    bob.port.flushPendingJournals();
    expectOneEntryEach(alice, bob);
    for (const peer of [alice, bob]) expect(topLevelDone(peer)).toEqual([true]);
    stopCapturing(bob);
    expect(setPackageCommentResolved(bob.store, parentId, false).ok).toBe(true);
    bob.port.flushPendingJournals();
    for (const peer of [alice, bob]) expect(topLevelDone(peer)).toEqual([false]);
    // Undo and redo of the reopen bring the resolve back and take it away again.
    expect(bob.room.session.undo()).toBe(true);
    bob.port.flushPendingJournals();
    alice.port.flushPendingJournals();
    for (const peer of [alice, bob]) expect(topLevelDone(peer)).toEqual([true]);
    expect(bob.room.session.redo()).toBe(true);
    bob.port.flushPendingJournals();
    alice.port.flushPendingJournals();
    for (const peer of [alice, bob]) expect(topLevelDone(peer)).toEqual([false]);
    expectOneEntryEach(alice, bob);
    expectConverged(alice, bob);
    const carol = await joinPeer(alice, 'carol');
    expectOneEntryEach(carol);
    expectConverged(alice, carol);
  });

  test('concurrent first replies survive undo, redo, and a new participant', async () => {
    const { alice, bob } = await pair(EMPTY);
    const parentId = addCommentOn(alice, 0, 'alice remark', 'Alice');
    const wire = wires.get(bob);
    if (!wire) throw new Error('peer has no relay');
    wire.pause();
    replyOn(alice, parentId, 0, 'alice reply');
    replyOn(bob, parentId, 0, 'bob reply');
    wire.resume();
    alice.port.flushPendingJournals();
    bob.port.flushPendingJournals();
    expect(bob.room.session.undo()).toBe(true);
    bob.port.flushPendingJournals();
    alice.port.flushPendingJournals();
    expectOneEntryEach(alice, bob);
    expect(setPackageCommentResolved(alice.store, parentId, true).ok).toBe(true);
    alice.port.flushPendingJournals();
    for (const peer of [alice, bob]) expect(topLevelDone(peer)).toEqual([true]);
    expect(bob.room.session.redo()).toBe(true);
    bob.port.flushPendingJournals();
    alice.port.flushPendingJournals();
    expectOneEntryEach(alice, bob);
    expectConverged(alice, bob);
    const carol = await joinPeer(alice, 'carol');
    expectOneEntryEach(carol);
    expectConverged(alice, carol);
  });
});

describe('resolving a comment replicates commentsExtended.xml, not only the story', () => {
  test('resolving a loaded comment without a record creates commentsExtended.xml on the peer', async () => {
    const { alice, bob } = await pair(LOADED_COMMENT);
    const commentId = '0';
    expect(packageOf(alice).parts.has(COMMENTS_EXTENDED_PART)).toBe(false);
    const result = setPackageCommentResolved(alice.store, commentId, true);
    expect(result.ok).toBe(true);
    alice.port.flushPendingJournals();
    expectCommentOnPeer(bob, commentId, 'alice remark');
    expectExtendedOnPeer(bob, true);
    expectConverged(alice, bob);
  });

  test('reopening a resolved comment clears done on the peer', async () => {
    const { alice, bob } = await pair(EMPTY);
    const commentId = addCommentOn(alice, 0, 'alice remark', 'Alice');
    expect(setPackageCommentResolved(alice.store, commentId, true).ok).toBe(true);
    alice.port.flushPendingJournals();
    expect(setPackageCommentResolved(alice.store, commentId, false).ok).toBe(true);
    alice.port.flushPendingJournals();
    expectCommentOnPeer(bob, commentId, 'alice remark');
    expectExtendedOnPeer(bob, false);
    expect(doneStates(alice)).toEqual([false]);
    expect(doneStates(bob)).toEqual([false]);
    expect(findText(packageOf(bob), 'Alpha').value).toBe('Alpha');
    expectConverged(alice, bob);
  });

  test('resolving a thread that already has commentsExtended.xml updates done', async () => {
    const { alice, bob } = await pair(EMPTY);
    const parentId = addCommentOn(alice, 0, 'alice remark', 'Alice');
    replyOn(alice, parentId, 0, 'alice reply');
    expect(setPackageCommentResolved(alice.store, parentId, true).ok).toBe(true);
    alice.port.flushPendingJournals();
    expectExtendedOnPeer(bob, true);
    expect(doneStates(bob).every((done) => done)).toBe(true);
    expectConverged(alice, bob);
  });

  test('two peers resolving different comments converge', async () => {
    const { alice, bob } = await pair(EMPTY);
    const aliceId = addCommentOn(alice, 0, 'alice remark', 'Alice');
    const bobId = addCommentOn(bob, 1, 'bob remark', 'Bob');
    const wire = wires.get(bob);
    if (!wire) throw new Error('peer has no relay');
    wire.pause();
    expect(setPackageCommentResolved(alice.store, aliceId, true).ok).toBe(true);
    alice.port.flushPendingJournals();
    expect(setPackageCommentResolved(bob.store, bobId, true).ok).toBe(true);
    bob.port.flushPendingJournals();
    wire.resume();
    alice.port.flushPendingJournals();
    bob.port.flushPendingJournals();
    expectCommentOnPeer(bob, aliceId, 'alice remark');
    expectCommentOnPeer(alice, bobId, 'bob remark');
    expect(doneStates(alice).filter((done) => done)).toHaveLength(2);
    expect(doneStates(bob).filter((done) => done)).toHaveLength(2);
    expectConverged(alice, bob);
  });

  test('resolve on one peer converges with a text edit on the anchored paragraph', async () => {
    const { alice, bob } = await pair(EMPTY);
    const commentId = addCommentOn(alice, 0, 'alice remark', 'Alice');
    const wire = wires.get(bob);
    if (!wire) throw new Error('peer has no relay');
    wire.pause();
    expect(setPackageCommentResolved(alice.store, commentId, true).ok).toBe(true);
    alice.port.flushPendingJournals();
    apply(bob, [{ op: 'insertText', paragraphId: paragraphIdAt(bob, 0), offset: 5, text: '!' }]);
    wire.resume();
    alice.port.flushPendingJournals();
    bob.port.flushPendingJournals();
    expectCommentOnPeer(bob, commentId, 'alice remark');
    expectExtendedOnPeer(bob, true);
    expect(nodeText(packageOf(alice).parts.get(packageOf(alice).mainDocumentPart)!.root)).toContain(
      'Alpha!'
    );
    expect(nodeText(packageOf(bob).parts.get(packageOf(bob).mainDocumentPart)!.root)).toContain(
      'Alpha!'
    );
    expectConverged(alice, bob);
  });
});

describe('deleting a comment replicates the stripped markers and the comments part', () => {
  test('large batch deletion survives concurrent text, reconnect, undo, redo, and reopen', async () => {
    const ids = Array.from({ length: 20 }, (_, index) => String(index + 1));
    const bytes = documentBytes(
      ids
        .map(
          (id) =>
            `<w:p><w:commentRangeStart w:id="${id}"/><w:r><w:t>Alpha</w:t></w:r><w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r></w:p>`
        )
        .join('') + '<w:p><w:r><w:t>x</w:t></w:r></w:p>'.repeat(12_500),
      {
        comments: `<w:comments xmlns:w="${W}">${ids.map((id) => `<w:comment w:id="${id}" w:author="Alice"><w:p><w:r><w:t>remark</w:t></w:r></w:p></w:comment>`).join('')}</w:comments>`,
      }
    );
    const { alice, bob } = await pair(bytes);
    const commentId = '1';
    const wire = wires.get(bob)!;
    wire.pause();
    expect(
      deletePackageComments(
        alice.store,
        ids.map((commentId) => ({ commentId }))
      )
    ).toBe(true);
    alice.port.flushPendingJournals();
    apply(bob, [{ op: 'insertText', paragraphId: paragraphIdAt(bob, 0), offset: 5, text: '!' }]);
    wire.resume();
    alice.port.flushPendingJournals();
    bob.port.flushPendingJournals();
    expectConverged(alice, bob);
    for (const id of ids) expect(commentTextOf(packageOf(bob), id)).toBeNull();
    expect(findText(packageOf(bob), 'Alpha!').value).toBe('Alpha!');
    expect(alice.room.session.undo()).toBe(true);
    for (const id of ids) expectCommentOnPeer(bob, id, 'remark');
    expectConverged(alice, bob);
    expect(alice.room.session.redo()).toBe(true);
    for (const id of ids) expect(commentTextOf(packageOf(bob), id)).toBeNull();
    expectConverged(alice, bob);
    const joined = await joinPeer(alice, 'carol');
    expect(commentTextOf(packageOf(joined), commentId)).toBeNull();
    expectConverged(alice, joined);
  }, 30_000);

  test('deleting a thread removes markers and the comment record on the peer', async () => {
    const { alice, bob } = await pair(EMPTY);
    const commentId = addCommentOn(alice, 0, 'alice remark', 'Alice');
    expectCommentOnPeer(bob, commentId, 'alice remark');
    expect(deletePackageComments(alice.store, [{ commentId }])).toBe(true);
    alice.port.flushPendingJournals();
    expect(markerIds(packageOf(bob), 'commentRangeStart')).not.toContain(commentId);
    expect(markerIds(packageOf(bob), 'commentReference')).not.toContain(commentId);
    expect(commentTextOf(packageOf(bob), commentId)).toBe(null);
    expect(findText(packageOf(bob), 'Alpha').value).toBe('Alpha');
    expect(findText(packageOf(alice), 'Alpha').value).toBe('Alpha');
    expectConverged(alice, bob);
  });

  test('deleting a reply leaves the parent and does not dangle on the peer', async () => {
    const { alice, bob } = await pair(EMPTY);
    const parentId = addCommentOn(alice, 0, 'alice remark', 'Alice');
    const replyId = replyOn(alice, parentId, 0, 'alice reply');
    expect(
      deletePackageComments(alice.store, [{ commentId: replyId, parentCommentId: parentId }])
    ).toBe(true);
    alice.port.flushPendingJournals();
    expectCommentOnPeer(bob, parentId, 'alice remark');
    expect(commentTextOf(packageOf(bob), replyId)).toBe(null);
    expect(markerIds(packageOf(bob), 'commentReference')).not.toContain(replyId);
    expect(findText(packageOf(bob), 'Alpha').value).toBe('Alpha');
    expectConverged(alice, bob);
  });

  test('a mixed batch replicates reply reparenting and an unrelated thread deletion', async () => {
    const { alice, bob } = await pair(EMPTY);
    const parentId = addCommentOn(alice, 0, 'parent', 'Alice');
    const replyId = replyOn(alice, parentId, 0, 'reply');
    const descendantId = replyOn(alice, replyId, 0, 'descendant');
    const otherId = addCommentOn(alice, 1, 'other', 'Alice');
    expect(
      deletePackageComments(alice.store, [
        { commentId: replyId, parentCommentId: parentId },
        { commentId: otherId },
      ])
    ).toBe(true);
    alice.port.flushPendingJournals();
    expectCommentOnPeer(bob, parentId, 'parent');
    expectCommentOnPeer(bob, descendantId, 'descendant');
    expect(commentTextOf(packageOf(bob), replyId)).toBeNull();
    expect(commentTextOf(packageOf(bob), otherId)).toBeNull();
    expectConverged(alice, bob);
    // Removing the retained parent must still reach its reparented descendant on both peers.
    expect(deletePackageComments(bob.store, [{ commentId: parentId }])).toBe(true);
    bob.port.flushPendingJournals();
    expect(commentTextOf(packageOf(alice), descendantId)).toBeNull();
    expectConverged(alice, bob);
  });
});

test('comments-only protection permits journaled comment work and preserves protected text', async () => {
  const files = unzipSync(EMPTY);
  files['word/settings.xml'] = strToU8(
    `<w:settings xmlns:w="${W}"><w:documentProtection w:edit="comments" w:enforcement="1"/></w:settings>`
  );
  files['[Content_Types].xml'] = strToU8(
    strFromU8(files['[Content_Types].xml']!).replace(
      '</Types>',
      '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>'
    )
  );
  files['word/_rels/document.xml.rels'] = strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/></Relationships>`
  );
  const { alice, bob } = await pair(zipSync(files));
  const id = addCommentOn(alice, 0, 'Protected review', 'Alice');
  replyOn(bob, id, 0, 'Reply');
  expectConverged(alice, bob);
  expect(setPackageCommentResolved(alice.store, id, true).ok).toBe(true);
  alice.port.flushPendingJournals();
  expectExtendedOnPeer(bob, true);
  expectConverged(alice, bob);
  expect(deletePackageComments(bob.store, [{ commentId: id }])).toBe(true);
  bob.port.flushPendingJournals();
  expectConverged(alice, bob);
  expect(markerIds(packageOf(alice), 'commentRangeStart')).toHaveLength(0);
  expect(findText(packageOf(alice), 'Alpha').value).toBe('Alpha');
  expect(
    alice.store.bodyStore().transact((ctx) => {
      ctx.apply({ op: 'insertText', paragraphId: paragraphIdAt(alice, 0), offset: 0, text: 'X' });
    })
  ).toMatchObject({ ok: false, reason: 'locked' });
});

// The w:comment (CT_Comment, §17.13.4.2) and its anchors must change together.
// w:commentRangeStart and w:commentRangeEnd use CT_MarkupRange (§17.13.4.4 and
// §17.13.4.3). The w:commentReference uses CT_Markup (§17.13.4.5).
for (const at of [2, 3]) {
  test(`comment and markers stay together after interrupted Undo at write ${at}`, async () => {
    const { alice, bob } = await pair(WITH_COMMENTS);
    const id = addCommentOn(alice, 0, 'remark', 'Alice');
    expectCommentOnPeer(bob, id, 'remark');
    interruptUndo(recordsOf(alice), () => alice.room.session.undo(), at);
    const late = await joinPeer(alice, 'late');
    for (const peer of [alice, bob, late]) {
      const pkg = packageOf(peer);
      expect(commentTextOf(pkg, id)).toBeNull();
      for (const name of ['commentRangeStart', 'commentRangeEnd', 'commentReference'] as const) {
        expect(markerIds(pkg, name)).not.toContain(id);
      }
      expectConverged(alice, peer);
    }
    expect(alice.room.session.redo()).toBe(true);
    expectCommentOnPeer(bob, id, 'remark');
    expectConverged(alice, bob);
  });
}
