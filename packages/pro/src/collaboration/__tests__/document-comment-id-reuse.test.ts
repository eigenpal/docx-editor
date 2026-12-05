/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A new comment must not take the ids of a comment that can come back on a peer.
//
// ECMA-376 Part 1, 17.13.4.2 (`comment`, `CT_Comment`): `@w:id` (`ST_DecimalNumber`,
// Part 1, 17.18.10) is a unique identifier for the annotation. `w14:paraId` and `w15:commentEx` are
// extensions with no ECMA-376 subclause; a comment's paraId keys its thread entry. A deleted
// comment comes back through undo or redo, and a peer that is offline keeps it until it syncs.
// When a new comment took the id (and so the paraId) of such a comment, two thread entries had
// one key with different parents, and the room refused resolve, reopen, and delete.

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

const DOCUMENT_ID = 'comment-id-reuse-room';
const BODY: StoryScope = { kind: 'body' };
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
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
      '<w:p><w:r><w:t>Alpha beta</w:t></w:r></w:p><w:p><w:r><w:t>Gamma delta</w:t></w:r></w:p>' +
      '<w:sectPr/></w:body></w:document>'
  ),
});

interface Peer {
  readonly name: string;
  readonly ydoc: Y.Doc;
  readonly awareness: Awareness;
  readonly room: DocumentCollaborationHandle;
  readonly store: TreePackageStore;
  readonly port: ReturnType<typeof createCollaborationDocumentPort>;
  readonly detach: () => void;
}

const opened: Peer[] = [];
const stops: (() => void)[] = [];

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const peer of opened.splice(0)) {
    peer.detach();
    peer.room.destroy();
    peer.awareness.destroy();
    peer.ydoc.destroy();
  }
});

function attach(
  name: string,
  ydoc: Y.Doc,
  awareness: Awareness,
  room: DocumentCollaborationHandle
) {
  const loaded = readOoxmlPackage(room.document);
  if (!loaded.ok) throw new Error(loaded.reason);
  const main = loaded.package.parts.get(loaded.package.mainDocumentPart);
  if (!main) throw new Error('no main part');
  const store = new TreePackageStore(loaded.package, normalizeParagraphIdentity(main));
  const port = createCollaborationDocumentPort(store, { documentId: DOCUMENT_ID });
  const detach = room.session.attach(port);
  const peer: Peer = { name, ydoc, awareness, room, store, port, detach };
  opened.push(peer);
  return peer;
}

async function host(name: string): Promise<Peer> {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: DOCUMENT_ID,
    identity: { actorId: name, name },
    bootstrap: { kind: 'create', document: DOCUMENT },
  });
  return attach(name, ydoc, awareness, room);
}

async function join(from: Peer, name: string, actorId = name): Promise<Peer> {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(from.ydoc), 'join');
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: DOCUMENT_ID,
    identity: { actorId, name },
    bootstrap: { kind: 'join', timeoutMs: 5_000 },
  });
  return attach(name, ydoc, awareness, room);
}

/** A full mesh. A peer in `offline` neither sends nor receives until `reconnect`. */
function mesh(peers: Peer[]) {
  const offline = new Set<Peer>();
  for (const peer of peers) {
    const handler = (update: Uint8Array, origin: unknown) => {
      if (origin === 'relay' || offline.has(peer)) return;
      for (const to of peers) {
        if (to !== peer && !offline.has(to)) Y.applyUpdate(to.ydoc, update, 'relay');
      }
    };
    peer.ydoc.on('update', handler);
    stops.push(() => peer.ydoc.off('update', handler));
  }
  return {
    disconnect: (peer: Peer) => offline.add(peer),
    reconnect(peer: Peer) {
      offline.delete(peer);
      for (const other of peers) {
        if (other === peer || offline.has(other)) continue;
        Y.applyUpdate(
          other.ydoc,
          Y.encodeStateAsUpdate(peer.ydoc, Y.encodeStateVector(other.ydoc)),
          'relay'
        );
        Y.applyUpdate(
          peer.ydoc,
          Y.encodeStateAsUpdate(other.ydoc, Y.encodeStateVector(peer.ydoc)),
          'relay'
        );
      }
      flush(peers);
    },
  };
}

function flush(peers: readonly Peer[]): void {
  for (const peer of peers) peer.port.flushPendingJournals();
}

function walk(node: OoxmlNode, visit: (node: OoxmlNode) => void): void {
  visit(node);
  if (node.kind === 'textValue') return;
  for (const child of node.children) walk(child, visit);
}

function packageOf(peer: Peer): OoxmlPackage {
  return peer.store.currentPackage();
}

function firstParagraphId(peer: Peer): string {
  const ids: string[] = [];
  walk(peer.store.bodyStore().part.root, (node) => {
    if (node.kind === 'paragraph') ids.push(node.id);
  });
  if (!ids[0]) throw new Error('no paragraph');
  return ids[0];
}

function comment(peer: Peer, text: string, replyTo?: string): string {
  // One undo step per edit: the session merges writes that come close together.
  (peer.room.session as unknown as { undoManager: Y.UndoManager }).undoManager.stopCapturing();
  const result = addPackageComment(
    peer.store,
    {
      anchor: { paragraphId: firstParagraphId(peer), start: 0, end: 5 },
      author: peer.name,
      text,
      ...(replyTo === undefined ? {} : { replyToCommentId: replyTo }),
      actorId: peer.room.session.identity.actorId,
    },
    BODY
  );
  if (!result.ok) throw new Error(`comment refused: ${result.reason}`);
  peer.port.flushPendingJournals();
  return result.commentId;
}

function remove(peer: Peer, commentId: string): void {
  (peer.room.session as unknown as { undoManager: Y.UndoManager }).undoManager.stopCapturing();
  expect(deletePackageComments(peer.store, [{ commentId }])).toBe(true);
  peer.port.flushPendingJournals();
}

/** `w:id` → `w14:paraId` of the comment's last paragraph. */
function paraIds(peer: Peer): Map<string, string> {
  const result = new Map<string, string>();
  const part = packageOf(peer).parts.get(COMMENTS_PART);
  if (!part) return result;
  walk(part.root, (node) => {
    if (node.kind !== 'comment') return;
    const id = node.attributes.find((a) => a.namespaceUri === W && a.localName === 'id')?.value;
    let paraId: string | undefined;
    for (const child of node.children) {
      if (child.kind !== 'paragraph') continue;
      paraId = child.attributes.find(
        (a) => a.namespaceUri === W14 && a.localName === 'paraId'
      )?.value;
    }
    if (id !== undefined && paraId !== undefined) result.set(id, paraId.toUpperCase());
  });
  return result;
}

/** Comment ids in document order, duplicates kept. */
function commentIds(peer: Peer): string[] {
  const ids: string[] = [];
  const part = packageOf(peer).parts.get(COMMENTS_PART);
  if (!part) return ids;
  walk(part.root, (node) => {
    if (node.kind !== 'comment') return;
    const id = node.attributes.find((a) => a.namespaceUri === W && a.localName === 'id')?.value;
    if (id !== undefined) ids.push(id);
  });
  return ids;
}

/** Thread entry paraIds in part order, duplicates kept, and the parent of each. */
function entries(peer: Peer): { keys: string[]; parents: Map<string, string | undefined> } {
  const pkg = packageOf(peer);
  const part = pkg.parts.get(commentsExtendedPartNameOf(pkg, pkg.mainDocumentPart));
  const keys: string[] = [];
  if (!part) return { keys, parents: new Map() };
  walk(part.root, (node) => {
    if (node.kind === 'textValue' || node.localName !== 'commentEx') return;
    const paraId = node.attributes.find((a) => a.localName === 'paraId')?.value;
    if (paraId) keys.push(paraId.toUpperCase());
  });
  const parents = new Map<string, string | undefined>();
  for (const [key, state] of threadStateOfPart(part)) parents.set(key, state.parentParaId);
  return { keys, parents };
}

function expectUniqueIdentities(peer: Peer): void {
  const ids = commentIds(peer);
  expect(new Set(ids).size).toBe(ids.length);
  const keys = [...paraIds(peer).values()];
  expect(new Set(keys).size).toBe(keys.length);
  expect(keys.length).toBe(ids.length);
  const { keys: entryKeys } = entries(peer);
  expect(new Set(entryKeys).size).toBe(entryKeys.length);
}

/** Every comment still resolves and reopens, and every peer and a late joiner agree. */
async function expectHealthyRoom(peers: readonly Peer[]): Promise<void> {
  const [first] = peers as [Peer];
  for (const id of commentIds(first)) {
    for (const value of [true, false]) {
      expect(setPackageCommentResolved(first.store, id, value).ok).toBe(true);
      flush(peers);
    }
  }
  for (const peer of peers) {
    expectUniqueIdentities(peer);
    expect(packageFingerprint(packageOf(peer))).toBe(packageFingerprint(packageOf(first)));
    expect(saveReopenDigest(packageOf(peer))).toEqual(saveReopenDigest(packageOf(first)));
  }
  const reopened = readOoxmlPackage(writeOoxmlPackage(packageOf(first)));
  expect(reopened.ok).toBe(true);
  const late = await join(first, 'dave');
  expect(packageFingerprint(packageOf(late))).toBe(packageFingerprint(packageOf(first)));
}

describe('comment ids are not reused under collaboration', () => {
  test('a reply added after a delete keeps its own ids when another peer undoes and redoes the delete', async () => {
    const alice = await host('alice');
    const bob = await join(alice, 'bob');
    const peers = [alice, bob];
    mesh(peers);
    const rootA = comment(alice, 'root a');
    const rootB = comment(alice, 'root b');
    const oldReply = comment(alice, 'old reply', rootA);
    const oldReplyParaId = paraIds(alice).get(oldReply)!;

    remove(bob, oldReply);
    const newReply = comment(alice, 'new reply', rootB);
    expect(newReply).not.toBe(oldReply);
    const newReplyParaId = paraIds(alice).get(newReply)!;
    expect(newReplyParaId).not.toBe(oldReplyParaId);

    // Bob undoes his delete: the old reply comes back under its own ids and parent.
    expect(bob.room.session.undo()).toBe(true);
    flush(peers);
    const keys = paraIds(alice);
    for (const peer of peers) {
      expectUniqueIdentities(peer);
      const { parents } = entries(peer);
      expect(parents.get(oldReplyParaId)).toBe(keys.get(rootA));
      expect(parents.get(newReplyParaId)).toBe(keys.get(rootB));
    }

    // Bob redoes the delete: only the new reply is left, still under root b.
    expect(bob.room.session.redo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(commentIds(peer).sort()).toEqual([rootA, rootB, newReply].sort());
      expect(entries(peer).parents.get(newReplyParaId)).toBe(keys.get(rootB));
      expect(entries(peer).parents.has(oldReplyParaId)).toBe(false);
    }
    await expectHealthyRoom(peers);
  });

  test('a comment added after a delete does not take the id an offline peer still holds', async () => {
    const alice = await host('alice');
    const bob = await join(alice, 'bob');
    const peers = [alice, bob];
    const net = mesh(peers);
    const rootA = comment(alice, 'root a');
    const rootB = comment(alice, 'root b');
    const oldReply = comment(alice, 'old reply', rootA);

    net.disconnect(bob);
    // Bob replies to the old reply while offline; alice deletes it and replies elsewhere.
    const bobReply = comment(bob, 'bob reply', oldReply);
    remove(alice, oldReply);
    const newReply = comment(alice, 'new reply', rootB);
    expect(newReply).not.toBe(oldReply);
    expect(paraIds(alice).get(newReply)).not.toBe(paraIds(bob).get(oldReply));
    net.reconnect(bob);

    for (const peer of peers) {
      expectUniqueIdentities(peer);
      expect(commentIds(peer)).toContain(newReply);
      expect(commentIds(peer)).toContain(bobReply);
      const keys = paraIds(peer);
      expect(entries(peer).parents.get(keys.get(newReply)!)).toBe(keys.get(rootB));
    }
    await expectHealthyRoom(peers);
  });

  test('a second session of the same actor does not take an id that was live when it opened', async () => {
    const alice = await host('alice');
    const first = comment(alice, 'first');
    const firstParaId = paraIds(alice).get(first)!;
    const bob = await join(alice, 'bob');
    // Alice opens the room again, with the same actor, while her comment is still live.
    const again = await join(alice, 'alice-again', 'alice');
    const peers = [alice, bob, again];
    mesh(peers);
    remove(bob, first);
    const second = comment(again, 'second');
    expect(second).not.toBe(first);
    expect(paraIds(again).get(second)).not.toBe(firstParaId);
    // Bob undoes his delete: both comments live under their own ids and paraIds.
    expect(bob.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(commentIds(peer).sort()).toEqual([first, second].sort());
      expectUniqueIdentities(peer);
    }
    await expectHealthyRoom(peers);
  });

  test('a session of the same actor does not take an id it saw added and deleted by the other', async () => {
    const alice = await host('alice');
    const bob = await join(alice, 'bob');
    // Alice's second session opens before the comment exists, so only a received change shows it.
    const again = await join(alice, 'alice-again', 'alice');
    const peers = [alice, bob, again];
    mesh(peers);
    const first = comment(alice, 'first');
    flush(peers);
    expect(commentIds(again)).toEqual([first]);
    remove(alice, first);
    flush(peers);
    expect(commentIds(again)).toEqual([]);
    const second = comment(again, 'second');
    expect(second).not.toBe(first);
    // Alice undoes her delete: both comments live under their own ids and paraIds.
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(commentIds(peer).sort()).toEqual([first, second].sort());
      expectUniqueIdentities(peer);
    }
    await expectHealthyRoom(peers);
  });

  test('two peers that add comments at once, after deletes, mint distinct ids and paraIds', async () => {
    const alice = await host('alice');
    const bob = await join(alice, 'bob');
    const peers = [alice, bob];
    const net = mesh(peers);
    const goneA = comment(alice, 'gone a');
    remove(alice, goneA);
    remove(bob, comment(bob, 'gone b'));

    net.disconnect(bob);
    const fromAlice = comment(alice, 'alice now');
    const fromBob = comment(bob, 'bob now');
    const aliceReply = comment(alice, 'alice reply', fromAlice);
    const bobReply = comment(bob, 'bob reply', fromBob);
    // The deleted comment can come back through undo, so its id stays taken.
    expect(fromAlice).not.toBe(goneA);
    net.reconnect(bob);

    for (const peer of peers) {
      expect(commentIds(peer).sort()).toEqual([fromAlice, fromBob, aliceReply, bobReply].sort());
      expectUniqueIdentities(peer);
      const keys = paraIds(peer);
      const { parents } = entries(peer);
      expect(parents.get(keys.get(aliceReply)!)).toBe(keys.get(fromAlice));
      expect(parents.get(keys.get(bobReply)!)).toBe(keys.get(fromBob));
    }
    // Alice undoes her reply, her comment, and her delete: the deleted comment comes back
    // next to bob's comments, and no comment shares its ids.
    for (let step = 0; step < 3; step += 1) expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(commentIds(peer).sort()).toEqual([goneA, fromBob, bobReply].sort());
      expectUniqueIdentities(peer);
    }
    await expectHealthyRoom(peers);
  });
});
