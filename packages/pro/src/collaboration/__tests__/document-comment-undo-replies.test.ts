/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// An undo of a comment step keeps what other participants built on it.
//
// A participant adds a comment (`w:comment`, ECMA-376 Part 1, 17.13.4.2) and another replies to
// it. The reply's thread entry (`w15:commentEx`, an extension with no ECMA-376 subclause) names
// the comment as its parent. An undo of the comment's creation then changes nothing, so no
// reply, marker (17.13.4.3, 17.13.4.4, 17.13.4.5), or thread entry is left with no parent, and no
// reply is lost. An undo of the step that created a comment part (`w:comments`, 17.13.4.6)
// keeps the part while it holds members of other participants. A reply whose parent is away,
// after a concurrent undo or a redo, shows as a comment and joins its thread when the parent
// comes back.

import { afterEach, describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  addPackageComment,
  commentsExtendedPartNameOf,
  deletePackageComments,
  normalizeParagraphIdentity,
  readOoxmlPackage,
  setPackageCommentResolved,
  threadStateOfPart,
  writeOoxmlPackage,
  TreePackageStore,
  type OoxmlNode,
  type OoxmlPackage,
  type StoryScope,
} from '@docx-editor.dev/core/store';
import { createCollaborationDocumentPort } from '@docx-editor.dev/core/collaboration/replication';
import {
  createDocumentCollaboration,
  type DocumentCollaborationHandle,
} from '../document-session.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const DOCUMENT_ID = 'comment-undo-replies-room';
const BODY: StoryScope = { kind: 'body' };
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const COMMENTS_PART = '/word/comments.xml';

const DOCUMENT = zipSync({
  '[Content_Types].xml': strToU8(
    `<Types xmlns="${CT}">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>'
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
  ),
  'word/document.xml': strToU8(
    `<w:document xmlns:w="${W}"><w:body>` +
      '<w:p><w:r><w:t>Alpha one</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Bravo two</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Charlie three</w:t></w:r></w:p>' +
      '<w:sectPr/></w:body></w:document>'
  ),
});

const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const W15 = 'http://schemas.microsoft.com/office/word/2012/wordml';
const RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/**
 * A file whose only comment is a reply to a paraId that no comment holds. `extra` goes into the
 * thread part, such as a live entry for that missing parent.
 */
function danglingReply(extra = ''): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>' +
        '<Override PartName="/word/commentsExtended.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rId5" Type="${RELS}/comments" Target="comments.xml"/>` +
        '<Relationship Id="rId6" Type="http://schemas.microsoft.com/office/2011/relationships/commentsExtended" Target="commentsExtended.xml"/>' +
        '</Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>` +
        '<w:p><w:commentRangeStart w:id="7"/><w:r><w:t>Alpha one</w:t></w:r>' +
        '<w:commentRangeEnd w:id="7"/><w:r><w:commentReference w:id="7"/></w:r></w:p>' +
        '<w:p><w:r><w:t>Bravo two</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t>Charlie three</w:t></w:r></w:p>' +
        '<w:sectPr/></w:body></w:document>'
    ),
    'word/comments.xml': strToU8(
      `<w:comments xmlns:w="${W}" xmlns:w14="${W14}"><w:comment w:id="7" w:author="Ada">` +
        '<w:p w14:paraId="0000000E"><w:r><w:t>reply</w:t></w:r></w:p></w:comment></w:comments>'
    ),
    'word/commentsExtended.xml': strToU8(
      `<w15:commentsEx xmlns:w15="${W15}">` +
        `${extra}<w15:commentEx w15:paraId="0000000E" w15:paraIdParent="0000000F"/></w15:commentsEx>`
    ),
  });
}

const DANGLING_REPLY = danglingReply();
/** The same reply, with a live thread entry for the parent paraId that no comment holds. */
const SEEDED_PARENT_ENTRY = danglingReply('<w15:commentEx w15:paraId="0000000F"/>');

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

afterEach(() => {
  for (const stop of relays.splice(0)) stop();
  for (const peer of opened.splice(0)) {
    peer.detach();
    peer.room.destroy();
    peer.awareness.destroy();
    peer.ydoc.destroy();
  }
});

function attachPeer(ydoc: Y.Doc, awareness: Awareness, room: DocumentCollaborationHandle): Peer {
  const loaded = readOoxmlPackage(room.document);
  if (!loaded.ok) throw new Error(loaded.reason);
  const main = loaded.package.parts.get(loaded.package.mainDocumentPart);
  if (!main) throw new Error('no main part');
  const store = new TreePackageStore(loaded.package, normalizeParagraphIdentity(main));
  const port = createCollaborationDocumentPort(store, { documentId: DOCUMENT_ID });
  const detach = room.session.attach(port);
  const peer: Peer = { ydoc, awareness, room, store, port, detach };
  opened.push(peer);
  return peer;
}

async function host(document: Uint8Array = DOCUMENT): Promise<Peer> {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: DOCUMENT_ID,
    identity: { actorId: 'alice', name: 'alice' },
    bootstrap: { kind: 'create', document },
  });
  return attachPeer(ydoc, awareness, room);
}

/** Every participant in the room. Each local update reaches all the others, as a server relays it. */
const members: Peer[] = [];
/** While set, updates wait here, so edits made meanwhile are concurrent. */
let held: { readonly from: Peer; readonly update: Uint8Array }[] | null = null;

function deliver(from: Peer, update: Uint8Array): void {
  for (const other of members) if (other !== from) Y.applyUpdate(other.ydoc, update, 'relay');
}

/** Hold every update until `release`. */
function hold(): void {
  held = [];
}

function release(): void {
  const waiting = held ?? [];
  held = null;
  for (const { from, update } of waiting) deliver(from, update);
}

function connect(peer: Peer): void {
  const onUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === 'relay') return;
    if (held) held.push({ from: peer, update });
    else deliver(peer, update);
  };
  peer.ydoc.on('update', onUpdate);
  members.push(peer);
  relays.push(() => {
    peer.ydoc.off('update', onUpdate);
    members.splice(members.indexOf(peer), 1);
    held = null;
  });
}

/** A participant that joins the room from `from`'s state. */
async function join(from: Peer, name: string): Promise<Peer> {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(from.ydoc), 'join');
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: DOCUMENT_ID,
    identity: { actorId: name, name },
    bootstrap: { kind: 'join', timeoutMs: 5_000 },
  });
  const peer = attachPeer(ydoc, awareness, room);
  connect(peer);
  return peer;
}

/** Alice hosts; Bob and Carol join. */
async function room(document: Uint8Array = DOCUMENT): Promise<Peer[]> {
  const alice = await host(document);
  connect(alice);
  return [alice, await join(alice, 'bob'), await join(alice, 'carol')];
}

function flush(peers: readonly Peer[]): void {
  for (const peer of peers) peer.port.flushPendingJournals();
}

/** End the peer's current undo step, so its next edit undoes on its own. */
function stopCapturing(peer: Peer): void {
  (peer.room.session as unknown as { undoManager: Y.UndoManager }).undoManager.stopCapturing();
}

function paragraphId(peer: Peer, index: number): string {
  const ids: string[] = [];
  walk(peer.store.bodyStore().part.root, (node) => {
    if (node.kind === 'paragraph') ids.push(node.id);
  });
  const id = ids[index];
  if (!id) throw new Error(`no paragraph at ${index}`);
  return id;
}

function comment(peer: Peer, paragraph: number, text: string, replyTo?: string): string {
  stopCapturing(peer);
  const result = addPackageComment(
    peer.store,
    {
      anchor: { paragraphId: paragraphId(peer, paragraph), start: 0, end: 5 },
      author: peer.room.session.identity.actorId,
      text,
      ...(replyTo === undefined ? {} : { replyToCommentId: replyTo }),
      actorId: peer.room.session.identity.actorId,
    },
    BODY
  );
  if (!result.ok) throw new Error(String(result.reason));
  peer.port.flushPendingJournals();
  stopCapturing(peer);
  return result.commentId;
}

function walk(node: OoxmlNode, visit: (node: OoxmlNode) => void): void {
  visit(node);
  if (node.kind === 'textValue') return;
  for (const child of node.children) walk(child, visit);
}

function wmlId(node: OoxmlNode): string | undefined {
  if (node.kind === 'textValue') return undefined;
  return node.attributes.find((entry) => entry.localName === 'id' && entry.namespaceUri === W)
    ?.value;
}

function packageOf(peer: Peer): OoxmlPackage {
  return peer.store.currentPackage();
}

/** The comment ids in the comments part, in order. */
function commentIds(pkg: OoxmlPackage): string[] {
  const ids: string[] = [];
  const part = pkg.parts.get(COMMENTS_PART);
  if (!part) return ids;
  walk(part.root, (node) => {
    const id = node.kind === 'comment' ? wmlId(node) : undefined;
    if (id !== undefined) ids.push(id);
  });
  return ids;
}

/** The comment ids that the body's comment markers name, without repeats. */
function markerIds(pkg: OoxmlPackage): string[] {
  const ids = new Set<string>();
  const part = pkg.parts.get(pkg.mainDocumentPart);
  if (!part) return [];
  walk(part.root, (node) => {
    if (
      node.kind !== 'commentRangeStart' &&
      node.kind !== 'commentRangeEnd' &&
      node.kind !== 'commentReference'
    ) {
      return;
    }
    const id = wmlId(node);
    if (id !== undefined) ids.add(id);
  });
  return [...ids].sort();
}

/** The `w14:paraId` of each comment's paragraphs, upper case. */
function commentParaIds(pkg: OoxmlPackage): Set<string> {
  const ids = new Set<string>();
  const part = pkg.parts.get(COMMENTS_PART);
  if (!part) return ids;
  walk(part.root, (node) => {
    if (node.kind !== 'paragraph') return;
    const paraId = node.attributes.find((entry) => entry.localName === 'paraId');
    if (paraId) ids.add(paraId.value.toUpperCase());
  });
  return ids;
}

/** Each thread entry, as its paraId and the paraId of its parent. */
function threadEntries(pkg: OoxmlPackage): { paraId: string; parent?: string }[] {
  const part = pkg.parts.get(commentsExtendedPartNameOf(pkg, pkg.mainDocumentPart));
  if (!part) return [];
  return [...threadStateOfPart(part).entries()].map(([paraId, state]) => ({
    paraId: paraId.toUpperCase(),
    ...(state.parentParaId === undefined ? {} : { parent: state.parentParaId.toUpperCase() }),
  }));
}

/** No marker, reply, or thread entry names a comment that the package does not hold. */
function expectNoOrphans(peer: Peer): void {
  const pkg = packageOf(peer);
  const comments = commentIds(pkg);
  expect(markerIds(pkg)).toEqual([...comments].sort());
  const paraIds = commentParaIds(pkg);
  for (const entry of threadEntries(pkg)) {
    expect(paraIds.has(entry.paraId)).toBe(true);
    if (entry.parent !== undefined) expect(paraIds.has(entry.parent)).toBe(true);
  }
}

function expectConverged(peers: readonly Peer[]): void {
  const [first, ...rest] = peers.map(packageOf);
  for (const pkg of rest) {
    expect(packageFingerprint(pkg)).toBe(packageFingerprint(first!));
    expect(saveReopenDigest(pkg)).toEqual(saveReopenDigest(first!));
  }
}

/** Every comment accepts a resolve and a reopen, and Bob can then delete them all. */
function expectEditable(peers: readonly Peer[]): void {
  const [alice, bob] = peers;
  for (const id of commentIds(packageOf(alice!))) {
    for (const done of [true, false]) {
      expect(setPackageCommentResolved(alice!.store, id, done).ok).toBe(true);
      flush(peers);
    }
  }
  const all = commentIds(packageOf(bob!)).map((commentId) => ({ commentId }));
  if (all.length > 0) expect(deletePackageComments(bob!.store, all)).toBe(true);
  flush(peers);
  for (const peer of peers) {
    expect(commentIds(packageOf(peer))).toEqual([]);
    expect(threadEntries(packageOf(peer))).toEqual([]);
    expect(markerIds(packageOf(peer))).toEqual([]);
  }
  expectConverged(peers);
}

/** The saved package reopens, and a participant who joins now sees the same document. */
async function expectSavedAndJoined(peers: readonly Peer[], noOrphans = true): Promise<Peer> {
  const alice = peers[0]!;
  const reopened = readOoxmlPackage(writeOoxmlPackage(packageOf(alice)));
  if (!reopened.ok) throw new Error(reopened.reason);
  expect(saveReopenDigest(reopened.package)).toEqual(saveReopenDigest(packageOf(alice)));
  const dave = await join(alice, 'dave');
  if (noOrphans) expectNoOrphans(dave);
  expectConverged([alice, dave]);
  return dave;
}

/** Delete comments as one undo step of `peer`. */
function remove(peer: Peer, ...ids: string[]): void {
  stopCapturing(peer);
  expect(
    deletePackageComments(
      peer.store,
      ids.map((commentId) => ({ commentId }))
    )
  ).toBe(true);
  peer.port.flushPendingJournals();
  stopCapturing(peer);
}

/** Type `text` at the start of a body paragraph. */
function type(peer: Peer, paragraph: number, text: string): void {
  const result = peer.store.transact(BODY, (context) => {
    context.apply({ op: 'insertText', paragraphId: paragraphId(peer, paragraph), offset: 0, text });
  });
  if (!result.ok) throw new Error(result.detail ?? result.reason);
  peer.port.flushPendingJournals();
}

function sorted(ids: readonly string[]): string[] {
  return [...ids].sort();
}

describe('an undo of a comment that other participants replied to', () => {
  for (const earlier of [false, true]) {
    const where = earlier ? 'into existing comment parts' : 'that created the comment parts';
    test(`undo of a replied comment ${where} changes nothing`, async () => {
      const peers = await room();
      const [alice, bob, carol] = peers as [Peer, Peer, Peer];
      if (earlier) {
        const first = comment(bob, 2, 'earlier remark');
        comment(carol, 2, 'earlier reply', first);
      }
      const parent = comment(alice, 0, 'remark');
      comment(carol, 1, 'first reply', parent);
      comment(carol, 1, 'second reply', parent);
      flush(peers);
      const all = commentIds(packageOf(alice));
      const entries = threadEntries(packageOf(alice));
      expect(all).toHaveLength((earlier ? 2 : 0) + 3);
      expect(alice.room.session.undo()).toBe(true);
      flush(peers);
      for (const peer of peers) {
        expect(commentIds(packageOf(peer))).toEqual(all);
        expect(threadEntries(packageOf(peer))).toEqual(entries);
        expectNoOrphans(peer);
      }
      expectConverged(peers);
      // The step left the stack: it is not undone later, and nothing waits for a redo.
      expect(alice.room.session.canUndo()).toBe(false);
      expect(alice.room.session.canRedo()).toBe(false);
      // The author can still delete the thread, and an undo of that delete restores all of it.
      remove(alice, parent);
      flush(peers);
      for (const peer of peers) {
        expect(commentIds(packageOf(peer))).toHaveLength(earlier ? 2 : 0);
        expectNoOrphans(peer);
      }
      expect(alice.room.session.undo()).toBe(true);
      flush(peers);
      for (const peer of peers) {
        expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted(all));
        expectNoOrphans(peer);
      }
      expectConverged(peers);
      const dave = await expectSavedAndJoined(peers);
      expectEditable([alice, carol, dave]);
    });
  }

  test('an undo of a reply with a reply below it changes nothing', async () => {
    const peers = await room();
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];
    const parent = comment(alice, 0, 'remark');
    const reply = comment(bob, 1, 'reply', parent);
    const nested = comment(carol, 2, 'nested reply', reply);
    flush(peers);
    expect(bob.room.session.undo()).toBe(true);
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([parent, reply, nested]));
      expectNoOrphans(peer);
    }
    expectConverged(peers);
    const dave = await expectSavedAndJoined(peers);
    expectEditable([alice, carol, dave]);
  });

  test('when the replies are gone again, the undo removes the comment and each redo restores', async () => {
    const peers = await room();
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];
    const parent = comment(alice, 0, 'remark');
    const reply = comment(bob, 1, 'reply', parent);
    flush(peers);
    expect(bob.room.session.undo()).toBe(true);
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(commentIds(packageOf(peer))).toEqual([]);
      expect(threadEntries(packageOf(peer))).toEqual([]);
      expectNoOrphans(peer);
    }
    expect(alice.room.session.redo()).toBe(true);
    flush(peers);
    expect(bob.room.session.redo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([parent, reply]));
      expect(threadEntries(packageOf(peer)).filter((entry) => entry.parent)).toHaveLength(1);
      expectNoOrphans(peer);
    }
    expectConverged(peers);
    const dave = await expectSavedAndJoined(peers);
    expectEditable([alice, carol, dave]);
  });

  test("the author's own replies undo in order, and then the comment", async () => {
    const peers = await room();
    const [alice, , carol] = peers as [Peer, Peer, Peer];
    const parent = comment(alice, 0, 'remark');
    comment(alice, 1, 'own reply', parent);
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) expect(commentIds(packageOf(peer))).toEqual([parent]);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(commentIds(packageOf(peer))).toEqual([]);
      expectNoOrphans(peer);
    }
    expectConverged(peers);
    const dave = await expectSavedAndJoined(peers);
    expectEditable([alice, carol, dave]);
  });

  test('typing before a comment keeps its own undo step when the comment step is dropped', async () => {
    const peers = await room();
    const [alice, bob] = peers as [Peer, Peer, Peer];
    const before = packageFingerprint(packageOf(alice));
    const paragraph = paragraphId(alice, 2);
    const typed = alice.store.transact(BODY, (context) => {
      context.apply({ op: 'insertText', paragraphId: paragraph, offset: 0, text: 'x' });
    });
    expect(typed.ok).toBe(true);
    alice.port.flushPendingJournals();
    // No stop between the typing and the comment: the comment still starts a step of its own.
    const result = addPackageComment(
      alice.store,
      {
        anchor: { paragraphId: paragraphId(alice, 0), start: 0, end: 5 },
        author: 'alice',
        text: 'remark',
        actorId: 'alice',
      },
      BODY
    );
    if (!result.ok) throw new Error(String(result.reason));
    alice.port.flushPendingJournals();
    comment(bob, 1, 'reply', result.commentId);
    flush(peers);
    const withComment = packageFingerprint(packageOf(alice));
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    expect(packageFingerprint(packageOf(alice))).toBe(withComment);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    expect(packageFingerprint(packageOf(alice))).not.toBe(withComment);
    expect(packageFingerprint(packageOf(alice))).not.toBe(before);
    for (const peer of peers) {
      expect(commentIds(packageOf(peer))).toHaveLength(2);
      expectNoOrphans(peer);
    }
    expectConverged(peers);
  });
});

describe('an undo of a comment step that the drop rule must read correctly', () => {
  test('after an undo and a redo of the comment, a reply still keeps it', async () => {
    const peers = await room();
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];
    const parent = comment(alice, 0, 'remark');
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    expect(alice.room.session.redo()).toBe(true);
    flush(peers);
    const reply = comment(bob, 1, 'reply', parent);
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([parent, reply]));
      expectNoOrphans(peer);
    }
    expect(alice.room.session.canRedo()).toBe(false);
    expectConverged(peers);
    const dave = await expectSavedAndJoined(peers);
    expectEditable([alice, carol, dave]);
  });

  test('a comment in the middle of a paragraph is a step with nothing but the comment', async () => {
    const peers = await room();
    const [alice, bob] = peers as [Peer, Peer, Peer];
    const result = addPackageComment(
      alice.store,
      {
        anchor: { paragraphId: paragraphId(alice, 0), start: 1, end: 3 },
        author: 'alice',
        text: 'remark',
        actorId: 'alice',
      },
      BODY
    );
    if (!result.ok) throw new Error(String(result.reason));
    alice.port.flushPendingJournals();
    const reply = comment(bob, 1, 'reply', result.commentId);
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([result.commentId, reply]));
      expectNoOrphans(peer);
    }
    expectConverged(peers);
  });

  test('an undo group with a comment and typing undoes as a whole, and the reply stays a comment', async () => {
    const peers = await room();
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];
    const other = comment(carol, 2, 'other remark');
    flush(peers);
    const before = packageFingerprint(packageOf(alice));
    const group = alice.room.session.beginUndoGroup();
    type(alice, 2, 'ZZZ');
    const parent = comment(alice, 0, 'remark');
    type(alice, 2, 'YYY');
    group.end();
    flush(peers);
    const reply = comment(bob, 1, 'reply', parent);
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    // The typing and the comment go. The reply stays, as a comment of its own.
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([other, reply]));
      expect(sorted(markerIds(packageOf(peer)))).toEqual(sorted([other, reply]));
    }
    expectConverged(peers);
    expect(alice.room.session.redo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([other, parent, reply]));
      expectNoOrphans(peer);
    }
    expectConverged(peers);
    expect(packageFingerprint(packageOf(alice))).not.toBe(before);
    const dave = await expectSavedAndJoined(peers);
    expectEditable([alice, carol, dave]);
  });

  test('a group that adds a comment and deletes it again undoes its typing', async () => {
    const peers = await room();
    const [alice] = peers as [Peer, Peer, Peer];
    const before = packageFingerprint(packageOf(alice));
    const group = alice.room.session.beginUndoGroup();
    type(alice, 2, 'ZZZ');
    const own = comment(alice, 0, 'remark');
    expect(deletePackageComments(alice.store, [{ commentId: own }])).toBe(true);
    alice.port.flushPendingJournals();
    group.end();
    flush(peers);
    const typed = packageFingerprint(packageOf(alice));
    expect(typed).not.toBe(before);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) expect(commentIds(packageOf(peer))).toEqual([]);
    expect(packageFingerprint(packageOf(alice))).not.toBe(typed);
    expect(alice.room.session.canRedo()).toBe(true);
    expectConverged(peers);
  });

  test("an undo of a comment that another participant deleted changes nothing, and that participant's undo restores it whole", async () => {
    const peers = await room();
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];
    const other = comment(carol, 2, 'other remark');
    const parent = comment(alice, 0, 'remark');
    flush(peers);
    const whole = packageFingerprint(packageOf(alice));
    remove(bob, parent);
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    expect(bob.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([other, parent]));
      expectNoOrphans(peer);
      expect(packageFingerprint(packageOf(peer))).toBe(whole);
    }
    const dave = await expectSavedAndJoined(peers);
    expectEditable([alice, carol, dave]);
  });
});

describe('an undo of the step that created a comment part', () => {
  test("keeps the part for another participant's comment, and a redo restores both", async () => {
    const peers = await room();
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];
    // Alice's comment creates the comments part. Carol comments on her own and resolves it.
    const first = comment(alice, 0, 'remark');
    const own = comment(carol, 1, 'own remark');
    expect(setPackageCommentResolved(carol.store, own, true).ok).toBe(true);
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(commentIds(packageOf(peer))).toEqual([own]);
      expect(threadEntries(packageOf(peer))).toHaveLength(1);
      expectNoOrphans(peer);
    }
    expectConverged(peers);
    const erin = await expectSavedAndJoined(peers);
    expect(commentIds(packageOf(erin))).toEqual([own]);
    const everyone = [...peers, erin];
    expect(alice.room.session.redo()).toBe(true);
    flush(everyone);
    for (const peer of everyone) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([first, own]));
      expect(threadEntries(packageOf(peer))).toHaveLength(1);
      expectNoOrphans(peer);
    }
    expectConverged(everyone);
    const dave = await expectSavedAndJoined(everyone);
    expectEditable([alice, bob, dave]);
  });

  test('keeps the thread part for the entries of another reply', async () => {
    const peers = await room();
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];
    const parent = comment(alice, 0, 'remark');
    // Bob's reply creates the part for thread entries. Carol's reply adds an entry to it.
    const first = comment(bob, 1, 'first reply', parent);
    const second = comment(carol, 2, 'second reply', parent);
    flush(peers);
    expect(bob.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([parent, second]));
      expect(threadEntries(packageOf(peer)).filter((entry) => entry.parent)).toHaveLength(1);
      expectNoOrphans(peer);
    }
    expectConverged(peers);
    expect(setPackageCommentResolved(alice.store, parent, true).ok).toBe(true);
    flush(peers);
    expect(bob.room.session.redo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([parent, first, second]));
      expect(threadEntries(packageOf(peer)).filter((entry) => entry.parent)).toHaveLength(2);
      expectNoOrphans(peer);
    }
    expectConverged(peers);
    const dave = await expectSavedAndJoined(peers);
    expectEditable([alice, carol, dave]);
  });

  test('keeps an empty comment part in the room, and a saved file holds no comment part', async () => {
    const peers = await room();
    const [alice, , carol] = peers as [Peer, Peer, Peer];
    comment(alice, 0, 'remark');
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(commentIds(packageOf(peer))).toEqual([]);
      expectNoOrphans(peer);
    }
    expectConverged(peers);
    const saved = readOoxmlPackage(writeOoxmlPackage(packageOf(alice)));
    if (!saved.ok) throw new Error(saved.reason);
    expect(saved.package.parts.has(COMMENTS_PART)).toBe(false);
    // The file names the comment part in no relationship and in no content type.
    const files = unzipSync(writeOoxmlPackage(packageOf(alice)));
    for (const name of ['word/_rels/document.xml.rels', '[Content_Types].xml']) {
      expect(strFromU8(files[name] ?? new Uint8Array())).not.toContain('comments');
    }
    expect(alice.room.session.redo()).toBe(true);
    flush(peers);
    for (const peer of peers) expect(commentIds(packageOf(peer))).toHaveLength(1);
    const dave = await expectSavedAndJoined(peers);
    expectEditable([alice, carol, dave]);
  });
});

describe('a reply whose parent is not in the document', () => {
  for (const first of [true, false]) {
    const which = first ? 'the first comment of the document' : 'a comment';
    test(`a reply written at the same time as the undo of ${which} shows as a comment until the redo`, async () => {
      const peers = await room();
      const [alice, bob, carol] = peers as [Peer, Peer, Peer];
      const others = first ? [] : [comment(carol, 2, 'other remark')];
      const parent = comment(alice, 0, 'remark');
      flush(peers);
      hold();
      expect(alice.room.session.undo()).toBe(true);
      const reply = comment(bob, 1, 'reply', parent);
      flush(peers);
      release();
      flush(peers);
      for (const peer of peers) {
        expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([...others, reply]));
        expect(sorted(markerIds(packageOf(peer)))).toEqual(sorted([...others, reply]));
      }
      expectConverged(peers);
      // Every comment action works on the reply while its parent is away.
      for (const done of [true, false]) {
        expect(setPackageCommentResolved(carol.store, reply, done).ok).toBe(true);
        flush(peers);
      }
      expect(alice.room.session.redo()).toBe(true);
      flush(peers);
      for (const peer of peers) {
        expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([...others, parent, reply]));
        expectNoOrphans(peer);
      }
      expectConverged(peers);
      const dave = await expectSavedAndJoined(peers);
      expectEditable([alice, carol, dave]);
    });

    test(`a redo of a reply after an undo of ${which} brings the reply back as a comment`, async () => {
      const peers = await room();
      const [alice, bob, carol] = peers as [Peer, Peer, Peer];
      const others = first ? [] : [comment(carol, 2, 'other remark')];
      const parent = comment(alice, 0, 'remark');
      const reply = comment(bob, 1, 'reply', parent);
      flush(peers);
      expect(bob.room.session.undo()).toBe(true);
      flush(peers);
      expect(alice.room.session.undo()).toBe(true);
      flush(peers);
      for (const peer of peers) expect(commentIds(packageOf(peer))).toEqual(others);
      expect(bob.room.session.redo()).toBe(true);
      flush(peers);
      for (const peer of peers) {
        expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([...others, reply]));
        expect(sorted(markerIds(packageOf(peer)))).toEqual(sorted([...others, reply]));
      }
      expectConverged(peers);
      const erin = await expectSavedAndJoined(peers, false);
      const everyone = [...peers, erin];
      expect(alice.room.session.redo()).toBe(true);
      flush(everyone);
      for (const peer of everyone) {
        expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([...others, parent, reply]));
        expectNoOrphans(peer);
      }
      expectConverged(everyone);
      expectEditable([alice, carol, erin]);
    });
  }

  for (const earlier of [false, true]) {
    const where = earlier ? ' with another thread in the parts' : '';
    test(`an undo of a reply deletion keeps the reply when a delete removed its parent${where}`, async () => {
      const peers = await room();
      const [alice, bob, carol] = peers as [Peer, Peer, Peer];
      const other = earlier ? [comment(carol, 2, 'other remark')] : [];
      const parent = comment(alice, 0, 'remark');
      const reply = comment(bob, 1, 'reply', parent);
      flush(peers);
      remove(bob, reply);
      flush(peers);
      remove(alice, parent);
      flush(peers);
      // Bob's undo brings his reply back. Alice can still undo her delete, so the reply stays.
      expect(bob.room.session.undo()).toBe(true);
      flush(peers);
      for (const peer of peers) {
        expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([...other, reply]));
      }
      expectConverged(peers);
      // Alice's undo brings the parent back, and the reply belongs to its thread again.
      expect(alice.room.session.undo()).toBe(true);
      flush(peers);
      for (const peer of peers) {
        expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([...other, parent, reply]));
        expect(threadEntries(packageOf(peer)).filter((entry) => entry.parent)).toHaveLength(1);
        expectNoOrphans(peer);
      }
      expectConverged(peers);
      const dave = await expectSavedAndJoined(peers);
      expectEditable([alice, carol, dave]);
    });
  }

  test('a redo of a delete keeps a reply written after the undo, and an undo restores the thread', async () => {
    const peers = await room();
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];
    const other = comment(carol, 2, 'other remark');
    const parent = comment(alice, 0, 'remark');
    flush(peers);
    remove(alice, parent);
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    const reply = comment(bob, 1, 'reply', parent);
    flush(peers);
    expect(alice.room.session.redo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([other, reply]));
    }
    expectConverged(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([other, parent, reply]));
      expectNoOrphans(peer);
    }
    expectConverged(peers);
    const dave = await expectSavedAndJoined(peers);
    expectEditable([alice, carol, dave]);
  });

  for (const [label, file, entries] of [
    ['', DANGLING_REPLY, 1],
    [' and a live entry for that parent', SEEDED_PARENT_ENTRY, 2],
  ] as const) {
    test(`an undo brings back a reply whose parent the file never held${label}`, async () => {
      const peers = await room(file);
      const [alice, , carol] = peers as [Peer, Peer, Peer];
      expect(commentIds(packageOf(alice))).toEqual(['7']);
      remove(alice, '7');
      flush(peers);
      for (const peer of peers) expect(commentIds(packageOf(peer))).toEqual([]);
      expect(alice.room.session.undo()).toBe(true);
      flush(peers);
      for (const peer of peers) {
        expect(commentIds(packageOf(peer))).toEqual(['7']);
        expect(markerIds(packageOf(peer))).toEqual(['7']);
        expect(threadEntries(packageOf(peer))).toContainEqual({
          paraId: '0000000E',
          parent: '0000000F',
        });
        expect(threadEntries(packageOf(peer))).toHaveLength(entries);
      }
      expectConverged(peers);
      const dave = await expectSavedAndJoined(peers, false);
      expect(commentIds(packageOf(dave))).toEqual(['7']);
      expect(carol.room.session.status()).toBe('ready');
    });
  }
});
