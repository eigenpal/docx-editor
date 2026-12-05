/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// An undo that takes a comment away also takes away the replies to it.
//
// A participant adds a comment, another replies to it, and the first participant undoes the
// comment. The replies (`w:comment`, ECMA-376 Part 1, 17.13.4.2), their markers (17.13.4.3,
// 17.13.4.4, 17.13.4.5), and their thread entries (`w15:commentEx`, an extension with no
// ECMA-376 subclause) must go with it on every replica. A reply whose parent is gone, or a
// thread entry whose comment is gone, is metadata that names nothing.

import { afterEach, describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { strToU8, zipSync } from 'fflate';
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

async function host(): Promise<Peer> {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: DOCUMENT_ID,
    identity: { actorId: 'alice', name: 'alice' },
    bootstrap: { kind: 'create', document: DOCUMENT },
  });
  return attachPeer(ydoc, awareness, room);
}

/** Every participant in the room. Each local update reaches all the others, as a server relays it. */
const members: Peer[] = [];

function connect(peer: Peer): void {
  const deliver = (update: Uint8Array, origin: unknown) => {
    if (origin === 'relay') return;
    for (const other of members) if (other !== peer) Y.applyUpdate(other.ydoc, update, 'relay');
  };
  peer.ydoc.on('update', deliver);
  members.push(peer);
  relays.push(() => {
    peer.ydoc.off('update', deliver);
    members.splice(members.indexOf(peer), 1);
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
async function room(): Promise<Peer[]> {
  const alice = await host();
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
async function expectSavedAndJoined(peers: readonly Peer[]): Promise<Peer> {
  const alice = peers[0]!;
  const reopened = readOoxmlPackage(writeOoxmlPackage(packageOf(alice)));
  if (!reopened.ok) throw new Error(reopened.reason);
  expect(saveReopenDigest(reopened.package)).toEqual(saveReopenDigest(packageOf(alice)));
  const dave = await join(alice, 'dave');
  expectNoOrphans(dave);
  expectConverged([alice, dave]);
  return dave;
}

describe('an undo of a comment takes its replies with it', () => {
  for (const earlier of [false, true]) {
    const where = earlier ? 'into existing comment parts' : 'that created the comment parts';
    test(`undo of a comment ${where} leaves no orphan reply or thread entry`, async () => {
      const peers = await room();
      const [alice, bob, carol] = peers as [Peer, Peer, Peer];
      let kept: string[] = [];
      if (earlier) {
        const first = comment(alice, 2, 'earlier remark');
        comment(carol, 2, 'earlier reply', first);
        kept = commentIds(packageOf(alice));
      }
      const parent = comment(alice, 0, 'remark');
      comment(carol, 1, 'first reply', parent);
      comment(carol, 1, 'second reply', parent);
      flush(peers);
      expect(commentIds(packageOf(alice))).toHaveLength(kept.length + 3);
      expect(alice.room.session.undo()).toBe(true);
      flush(peers);
      for (const peer of peers) {
        expect(commentIds(packageOf(peer))).toEqual(kept);
        expectNoOrphans(peer);
      }
      expectConverged(peers);
      // A new thread writes the comment parts again. The removed replies stay out of them.
      const later = comment(bob, 2, 'later remark');
      comment(bob, 2, 'later reply', later);
      flush(peers);
      for (const peer of peers) {
        expect(commentIds(packageOf(peer))).toHaveLength(kept.length + 2);
        expect(threadEntries(packageOf(peer))).toHaveLength((earlier ? 2 : 0) + 2);
        expectNoOrphans(peer);
      }
      expectConverged(peers);
      const dave = await expectSavedAndJoined(peers);
      expectEditable([alice, carol, dave]);
    });
  }

  test('a redo of the undo brings back the comment without the removed replies', async () => {
    const peers = await room();
    const [alice, , carol] = peers as [Peer, Peer, Peer];
    const parent = comment(alice, 0, 'remark');
    comment(carol, 1, 'first reply', parent);
    comment(carol, 1, 'second reply', parent);
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    // Carol comments again, and her new comment can take the ID of a removed reply.
    const fresh = comment(carol, 2, 'fresh remark');
    expect(alice.room.session.redo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      const ids = commentIds(packageOf(peer));
      expect([...ids].sort()).toEqual([parent, fresh].sort());
      expect(threadEntries(packageOf(peer))).toEqual([]);
      expectNoOrphans(peer);
    }
    expectConverged(peers);
    // A second undo and redo cycle stays consistent.
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(commentIds(packageOf(peer))).toEqual([fresh]);
      expectNoOrphans(peer);
    }
    expect(alice.room.session.redo()).toBe(true);
    flush(peers);
    for (const peer of peers) expectNoOrphans(peer);
    expectConverged(peers);
    const dave = await expectSavedAndJoined(peers);
    expectEditable([alice, carol, dave]);
  });
});
