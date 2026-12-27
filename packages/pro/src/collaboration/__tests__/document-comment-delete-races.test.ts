/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A comment deleted offline while another participant resolves it or replies to it.
//
// The resolve or the first reply creates the comment's thread entry (`w15:commentEx`, keyed by
// `w15:paraId`). The participant that deletes the comment never saw that entry, so its delete
// cannot remove it. After the reconnect, the comment is gone on every replica, and no thread
// entry may stay for a comment paraId that the comments part does not hold.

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
import { packageFingerprint, saveReopenDigest, walk } from './document-support.ts';
import { DocumentRegistry } from '../document/registry.ts';
import { JournalProjection } from '../document/journal-projection.ts';
import {
  isThreadPartRoot,
  releaseOrphanEntries,
  sharedCommentParaIds,
} from '../document/thread-entry-liveness.ts';
import type { SharedEffect } from '../document/shared-effect.ts';
import { recordsOf } from './room-records-support.ts';

const DOCUMENT_ID = 'comment-delete-race-room';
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
      '<w:p><w:r><w:t>Alpha</w:t></w:r></w:p><w:p><w:r><w:t>Bravo</w:t></w:r></w:p>' +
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

interface Wire {
  pause(): void;
  resume(): void;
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

/** Fixed client ids, so the merge order of concurrent inserts is the same on each run. */
const CLIENT_IDS: Record<string, number> = {
  alice: 1001,
  bob: 2002,
  carol: 3003,
  dave: 4004,
  alice2: 5005,
};

async function openPeer(
  name: string,
  host?: Peer,
  document = DOCUMENT,
  actorId = name
): Promise<Peer> {
  const ydoc = new Y.Doc();
  ydoc.clientID = CLIENT_IDS[name]!;
  const awareness = new Awareness(ydoc);
  if (host) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(host.ydoc), 'join');
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: DOCUMENT_ID,
    identity: { actorId, name },
    bootstrap: host ? { kind: 'join', timeoutMs: 5_000 } : { kind: 'create', document },
  });
  const loaded = readOoxmlPackage(room.document);
  if (!loaded.ok) throw new Error(loaded.reason);
  const main = loaded.package.parts.get(loaded.package.mainDocumentPart)!;
  const store = new TreePackageStore(loaded.package, normalizeParagraphIdentity(main));
  const port = createCollaborationDocumentPort(store, { documentId: DOCUMENT_ID });
  const detach = room.session.attach(port);
  const peer: Peer = { ydoc, awareness, room, store, port, detach };
  opened.push(peer);
  return peer;
}

/**
 * A two-way relay between two peers that can hold its updates, as a lost connection does. It
 * forwards what a peer received over another relay too, so peers reach each other via the host.
 */
function wire(left: Peer, right: Peer): Wire {
  let paused = false;
  const held: { readonly target: Y.Doc; readonly update: Uint8Array }[] = [];
  const self = {};
  const forward = (target: Y.Doc) => (update: Uint8Array, origin: unknown) => {
    if (origin === self) return;
    if (paused) held.push({ target, update });
    else Y.applyUpdate(target, update, self);
  };
  const onLeft = forward(right.ydoc);
  const onRight = forward(left.ydoc);
  left.ydoc.on('update', onLeft);
  right.ydoc.on('update', onRight);
  stops.push(() => {
    left.ydoc.off('update', onLeft);
    right.ydoc.off('update', onRight);
  });
  return {
    pause: () => {
      paused = true;
    },
    resume: () => {
      paused = false;
      for (const { target, update } of held.splice(0)) Y.applyUpdate(target, update, self);
    },
  };
}

function flush(...peers: Peer[]): void {
  for (const peer of peers) peer.port.flushPendingJournals();
}

function packageOf(peer: Peer): OoxmlPackage {
  return peer.store.currentPackage();
}

function firstParagraphId(peer: Peer): string {
  let id: string | null = null;
  walk(peer.store.bodyStore().part.root, (node) => {
    if (id === null && node.kind === 'paragraph') id = node.id;
  });
  if (id === null) throw new Error('no paragraph');
  return id;
}

function comment(peer: Peer, text: string, replyToCommentId?: string): string {
  const result = addPackageComment(
    peer.store,
    {
      anchor: { paragraphId: firstParagraphId(peer), start: 0, end: 5 },
      author: 'Reviewer',
      text,
      ...(replyToCommentId === undefined ? {} : { replyToCommentId }),
      actorId: peer.room.session.identity.actorId,
    },
    BODY
  );
  if (!result.ok) throw new Error(String(result.reason));
  flush(peer);
  return result.commentId;
}

function attributeOf(node: OoxmlNode, namespaceUri: string, localName: string): string | null {
  if (node.kind === 'textValue') return null;
  const found = node.attributes.find(
    (entry) => entry.namespaceUri === namespaceUri && entry.localName === localName
  );
  return found?.value ?? null;
}

/** Each comment's `w:id`, mapped to the `w14:paraId` of its last paragraph. */
function commentParaIds(pkg: OoxmlPackage): Map<string, string> {
  const ids = new Map<string, string>();
  const part = pkg.parts.get(COMMENTS_PART);
  if (!part) return ids;
  walk(part.root, (node) => {
    if (node.kind !== 'comment') return;
    const paragraphs = node.children.filter((child) => child.kind === 'paragraph');
    const paraId = attributeOf(paragraphs.at(-1)!, W14, 'paraId');
    const id = attributeOf(node, W, 'id');
    if (id !== null && paraId !== null) ids.set(id, paraId.toUpperCase());
  });
  return ids;
}

/** The `w15:paraId` of each thread entry, upper-cased. */
function threadEntryParaIds(pkg: OoxmlPackage): string[] {
  const part = pkg.parts.get(commentsExtendedPartNameOf(pkg, pkg.mainDocumentPart));
  const ids: string[] = [];
  if (!part) return ids;
  walk(part.root, (node) => {
    if (node.kind === 'textValue' || node.localName !== 'commentEx') return;
    const paraId = node.attributes.find((entry) => entry.localName === 'paraId');
    if (paraId) ids.push(paraId.value.toUpperCase());
  });
  return ids;
}

/** Each thread entry's state, by its upper-cased `w15:paraId`. */
function threadStates(pkg: OoxmlPackage): Map<string, { parentParaId?: string; done: boolean }> {
  const part = pkg.parts.get(commentsExtendedPartNameOf(pkg, pkg.mainDocumentPart));
  const states = new Map<string, { parentParaId?: string; done: boolean }>();
  if (!part) return states;
  for (const [paraId, state] of threadStateOfPart(part)) {
    states.set(paraId.toUpperCase(), {
      done: state.done,
      ...(state.parentParaId === undefined
        ? {}
        : { parentParaId: state.parentParaId.toUpperCase() }),
    });
  }
  return states;
}

/**
 * The comment is gone and every thread entry names a comment the package still holds. A
 * concurrent reply keeps its entry, whose `w15:paraIdParent` can name only `deletedParaId`.
 */
function expectDeletedWithoutOrphans(
  pkg: OoxmlPackage,
  deletedId: string,
  deletedParaId?: string
): void {
  const comments = commentParaIds(pkg);
  expect(comments.has(deletedId)).toBe(false);
  const live = new Set(comments.values());
  const entries = threadEntryParaIds(pkg);
  expect(entries.filter((paraId) => !live.has(paraId))).toEqual([]);
  expect(new Set(entries).size).toBe(entries.length);
  const parents = [...threadStates(pkg).values()].flatMap((state) =>
    state.parentParaId === undefined ? [] : [state.parentParaId]
  );
  for (const parent of parents.filter((paraId) => !live.has(paraId))) {
    expect(parent).toBe(deletedParaId!);
  }
}

/** End the peer's current undo step, so its next edit undoes on its own. */
function stopCapturing(peer: Peer): void {
  (peer.room.session as unknown as { undoManager: Y.UndoManager }).undoManager.stopCapturing();
}

/** Every peer holds the same document, and so does a peer that joins now. */
async function expectAllConverged(host: Peer, ...peers: Peer[]): Promise<Peer> {
  const fingerprint = packageFingerprint(packageOf(host));
  for (const peer of peers) {
    expect(peer.room.session.status()).toBe('ready');
    expect(packageFingerprint(packageOf(peer))).toBe(fingerprint);
  }
  const late = await openPeer('dave', host);
  wire(host, late);
  expect(packageFingerprint(packageOf(late))).toBe(fingerprint);
  return late;
}

type Race = 'resolve' | 'first reply' | 'second reply';

/**
 * Alice hosts. Bob and Carol each reach the room through Alice. Both lose their connection;
 * Bob deletes the comment, and Carol resolves it or replies to it. Then they reconnect in
 * `order`.
 */
async function deleteRace(race: Race, order: readonly ('bob' | 'carol')[]): Promise<void> {
  const alice = await openPeer('alice');
  const bob = await openPeer('bob', alice);
  const bobWire = wire(alice, bob);
  const carol = await openPeer('carol', alice);
  const carolWire = wire(alice, carol);
  const target = comment(alice, 'remark');
  const targetParaId = commentParaIds(packageOf(alice)).get(target)!;
  if (race === 'second reply') comment(alice, 'first reply', target);
  flush(alice, bob, carol);
  bobWire.pause();
  carolWire.pause();
  expect(deletePackageComments(bob.store, [{ commentId: target }])).toBe(true);
  flush(bob);
  if (race === 'resolve') {
    expect(setPackageCommentResolved(carol.store, target, true).ok).toBe(true);
    flush(carol);
  }
  const reply = race === 'resolve' ? null : comment(carol, `${race} from carol`, target);
  const replyParaId = reply === null ? null : commentParaIds(packageOf(carol)).get(reply)!;
  for (const name of order) {
    (name === 'bob' ? bobWire : carolWire).resume();
    flush(alice, bob, carol);
  }
  const peers = [alice, bob, carol];
  for (const peer of peers) {
    expect(peer.room.session.status()).toBe('ready');
    expectDeletedWithoutOrphans(packageOf(peer), target, targetParaId);
    // The concurrent reply stays as a comment of its own, and its entry still names the
    // deleted comment as its parent.
    if (reply !== null) {
      expect(commentParaIds(packageOf(peer)).get(reply)).toBe(replyParaId!);
      expect(threadStates(packageOf(peer)).get(replyParaId!)?.parentParaId).toBe(targetParaId);
    }
  }
  const fingerprint = packageFingerprint(packageOf(alice));
  for (const peer of [bob, carol]) {
    expect(packageFingerprint(packageOf(peer))).toBe(fingerprint);
    expect(saveReopenDigest(packageOf(peer))).toEqual(saveReopenDigest(packageOf(alice)));
  }
  // The saved file holds no thread entry for the deleted comment either.
  const reopened = readOoxmlPackage(writeOoxmlPackage(packageOf(alice)));
  if (!reopened.ok) throw new Error(reopened.reason);
  expectDeletedWithoutOrphans(reopened.package, target, targetParaId);
  // A participant who joins after the merge reads the same document.
  const dave = await openPeer('dave', alice);
  wire(alice, dave);
  expect(packageFingerprint(packageOf(dave))).toBe(fingerprint);
  // The room stays usable: every comment that is left resolves, reopens, and deletes.
  const left = [...commentParaIds(packageOf(bob)).keys()];
  for (const id of left) {
    expect(setPackageCommentResolved(bob.store, id, true).ok).toBe(true);
    flush(bob);
    expect(setPackageCommentResolved(bob.store, id, false).ok).toBe(true);
    flush(bob);
  }
  if (left.length > 0) {
    expect(
      deletePackageComments(
        bob.store,
        left.map((commentId) => ({ commentId }))
      )
    ).toBe(true);
  }
  flush(alice, bob, carol, dave);
  for (const peer of [alice, bob, carol, dave]) {
    expect(commentParaIds(packageOf(peer)).size).toBe(0);
    expect(threadEntryParaIds(packageOf(peer))).toEqual([]);
  }
  expect(packageFingerprint(packageOf(dave))).toBe(packageFingerprint(packageOf(alice)));
}

describe('a comment deleted offline while another participant changes its thread', () => {
  for (const race of ['resolve', 'first reply', 'second reply'] as const) {
    test(`delete wins over a concurrent ${race} when the deleting peer reconnects first`, async () => {
      await deleteRace(race, ['bob', 'carol']);
    });
    test(`delete wins over a concurrent ${race} when the other peer reconnects first`, async () => {
      await deleteRace(race, ['carol', 'bob']);
    });
  }
});

describe('an undo of the delete', () => {
  for (const race of ['resolve', 'first reply'] as const) {
    test(`shows the thread entry of a concurrent ${race} again`, async () => {
      const alice = await openPeer('alice');
      const bob = await openPeer('bob', alice);
      const bobWire = wire(alice, bob);
      const carol = await openPeer('carol', alice);
      const carolWire = wire(alice, carol);
      const target = comment(alice, 'remark');
      const targetParaId = commentParaIds(packageOf(alice)).get(target)!;
      flush(alice, bob, carol);
      bobWire.pause();
      carolWire.pause();
      stopCapturing(bob);
      expect(deletePackageComments(bob.store, [{ commentId: target }])).toBe(true);
      flush(bob);
      let replyParaId: string | null = null;
      if (race === 'resolve') {
        expect(setPackageCommentResolved(carol.store, target, true).ok).toBe(true);
        flush(carol);
      } else {
        const reply = comment(carol, 'reply from carol', target);
        replyParaId = commentParaIds(packageOf(carol)).get(reply)!;
      }
      bobWire.resume();
      carolWire.resume();
      flush(alice, bob, carol);
      for (const peer of [alice, bob, carol]) {
        expectDeletedWithoutOrphans(packageOf(peer), target, targetParaId);
      }
      stopCapturing(bob);
      expect(bob.room.session.undo()).toBe(true);
      flush(alice, bob, carol);
      const dave = await expectAllConverged(alice, bob, carol);
      for (const peer of [alice, bob, carol, dave]) {
        const pkg = packageOf(peer);
        expect(commentParaIds(pkg).get(target)).toBe(targetParaId);
        const states = threadStates(pkg);
        if (replyParaId === null) expect(states.get(targetParaId)?.done).toBe(true);
        else expect(states.get(replyParaId)?.parentParaId).toBe(targetParaId);
      }
    });
  }
});

describe('a hidden thread entry and a new comment', () => {
  test('a new comment that takes the paraId of a hidden entry does not show its resolve', async () => {
    const alice = await openPeer('alice');
    const carol = await openPeer('carol', alice);
    const carolWire = wire(alice, carol);
    const target = comment(alice, 'remark');
    const targetParaId = commentParaIds(packageOf(alice)).get(target)!;
    carolWire.pause();
    expect(setPackageCommentResolved(carol.store, target, true).ok).toBe(true);
    flush(carol);
    expect(deletePackageComments(alice.store, [{ commentId: target }])).toBe(true);
    flush(alice);
    carolWire.resume();
    flush(alice, carol);
    expect(threadEntryParaIds(packageOf(alice))).toEqual([]);
    // A new session of the same actor did not see the deleted comment. It mints the deleted
    // comment's id and paraId again, which the hidden entry still names.
    const reopened = await openPeer('alice2', alice, DOCUMENT, 'alice');
    wire(alice, reopened);
    const fresh = comment(reopened, 'new remark');
    flush(alice, carol, reopened);
    expect(commentParaIds(packageOf(alice)).get(fresh)).toBe(targetParaId);
    // Alice's session saw the deleted comment, so its next comment takes a new id and paraId.
    const own = comment(alice, 'own remark');
    flush(alice, carol, reopened);
    expect(commentParaIds(packageOf(alice)).get(own)).not.toBe(targetParaId);
    expect(own).not.toBe(fresh);
    const dave = await expectAllConverged(alice, carol, reopened);
    for (const peer of [alice, carol, reopened, dave]) {
      expect(threadStates(packageOf(peer)).get(targetParaId)?.done ?? false).toBe(false);
      expectDeletedWithoutOrphans(packageOf(peer), 'none');
    }
    expect(setPackageCommentResolved(carol.store, fresh, true).ok).toBe(true);
    flush(alice, carol);
    expect(threadStates(packageOf(alice)).get(targetParaId)?.done).toBe(true);
    // Alice's own comment shares the anchor, so it reads as a reply in the same thread.
    expect(threadEntryParaIds(packageOf(alice))).toContain(targetParaId);
    expectDeletedWithoutOrphans(packageOf(alice), 'none');
  });
});

const W15 = 'http://schemas.microsoft.com/office/word/2012/wordml';
const MAIN_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
const COMMENTS_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml';
const EXTENDED_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml';
const COMMENTS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments';
const EXTENDED_REL = 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended';

/** One comment (`11111111`) and a thread part that also holds an entry for no comment. */
const FILE_WITH_ORPHAN_ENTRY = zipSync({
  '[Content_Types].xml': strToU8(
    `<Types xmlns="${CT}">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      `<Override PartName="/word/document.xml" ContentType="${MAIN_TYPE}"/>` +
      `<Override PartName="/word/comments.xml" ContentType="${COMMENTS_TYPE}"/>` +
      `<Override PartName="/word/commentsExtended.xml" ContentType="${EXTENDED_TYPE}"/>` +
      '</Types>'
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
  ),
  'word/_rels/document.xml.rels': strToU8(
    `<Relationships xmlns="${REL}">` +
      `<Relationship Id="rId1" Type="${COMMENTS_REL}" Target="comments.xml"/>` +
      `<Relationship Id="rId2" Type="${EXTENDED_REL}" Target="commentsExtended.xml"/>` +
      '</Relationships>'
  ),
  'word/document.xml': strToU8(
    `<w:document xmlns:w="${W}"><w:body><w:p>` +
      '<w:commentRangeStart w:id="1"/><w:r><w:t>Alpha</w:t></w:r><w:commentRangeEnd w:id="1"/>' +
      '<w:r><w:commentReference w:id="1"/></w:r></w:p>' +
      '<w:p><w:r><w:t>Bravo</w:t></w:r></w:p><w:sectPr/></w:body></w:document>'
  ),
  'word/comments.xml': strToU8(
    `<w:comments xmlns:w="${W}" xmlns:w14="${W14}">` +
      '<w:comment w:id="1" w:author="Reviewer">' +
      '<w:p w14:paraId="11111111"><w:r><w:t>remark</w:t></w:r></w:p></w:comment></w:comments>'
  ),
  'word/commentsExtended.xml': strToU8(
    `<w15:commentsEx xmlns:w15="${W15}">` +
      '<w15:commentEx w15:paraId="11111111" w15:done="0"/>' +
      '<w15:commentEx w15:paraId="22222222" w15:done="1"/>' +
      '</w15:commentsEx>'
  ),
});

describe('thread entries the rule leaves alone', () => {
  test('an entry for no comment that the source file holds stays as loaded', async () => {
    const alice = await openPeer('alice', undefined, FILE_WITH_ORPHAN_ENTRY);
    const bob = await openPeer('bob', alice);
    wire(alice, bob);
    expect(threadEntryParaIds(packageOf(bob))).toEqual(['11111111', '22222222']);
    expect(setPackageCommentResolved(bob.store, '1', true).ok).toBe(true);
    flush(alice, bob);
    await expectAllConverged(alice, bob);
    for (const peer of [alice, bob]) {
      const states = threadStates(packageOf(peer));
      expect(states.get('11111111')?.done).toBe(true);
      expect(states.get('22222222')?.done).toBe(true);
    }
    const reopened = readOoxmlPackage(writeOoxmlPackage(packageOf(alice)));
    if (!reopened.ok) throw new Error(reopened.reason);
    expect(threadEntryParaIds(reopened.package)).toEqual(['11111111', '22222222']);
  });

  test('two peers that create the thread part at once keep the entry of the comment left', async () => {
    const alice = await openPeer('alice');
    const bob = await openPeer('bob', alice);
    const bobWire = wire(alice, bob);
    const carol = await openPeer('carol', alice);
    const carolWire = wire(alice, carol);
    const kept = comment(alice, 'kept remark');
    const deleted = comment(alice, 'deleted remark');
    const keptParaId = commentParaIds(packageOf(alice)).get(kept)!;
    flush(alice, bob, carol);
    bobWire.pause();
    carolWire.pause();
    // Each resolve creates the commentsExtended part, because the document has none yet.
    expect(setPackageCommentResolved(bob.store, kept, true).ok).toBe(true);
    flush(bob);
    expect(deletePackageComments(bob.store, [{ commentId: deleted }])).toBe(true);
    flush(bob);
    expect(setPackageCommentResolved(carol.store, deleted, true).ok).toBe(true);
    flush(carol);
    carolWire.resume();
    bobWire.resume();
    flush(alice, bob, carol);
    const dave = await expectAllConverged(alice, bob, carol);
    for (const peer of [alice, bob, carol, dave]) {
      expectDeletedWithoutOrphans(packageOf(peer), deleted);
      expect(threadEntryParaIds(packageOf(peer))).toEqual([keptParaId]);
      expect(threadStates(packageOf(peer)).get(keptParaId)?.done).toBe(true);
    }
    expect(setPackageCommentResolved(carol.store, kept, false).ok).toBe(true);
    flush(alice, bob, carol);
    expect(threadStates(packageOf(bob)).get(keptParaId)?.done).toBe(false);
  });
});

describe('a release after a pass that is not known to be current', () => {
  test('keeps the entries of comments that a concurrent comments part create adopts', async () => {
    const alice = await openPeer('alice');
    const bob = await openPeer('bob', alice);
    const bobWire = wire(alice, bob);
    const carol = await openPeer('carol', alice);
    const carolWire = wire(alice, carol);
    bobWire.pause();
    carolWire.pause();
    // Each comment creates the comments part offline; one part adopts the other's comment.
    const ids = [comment(bob, 'bob remark'), comment(carol, 'carol remark')];
    bobWire.resume();
    carolWire.resume();
    flush(alice, bob, carol);
    // Alice resolves both, so one thread part holds an entry for each, written by a peer.
    for (const id of ids) expect(setPackageCommentResolved(alice.store, id, true).ok).toBe(true);
    flush(alice, bob, carol);
    await expectAllConverged(alice, bob, carol);
    const paraIds = [...commentParaIds(packageOf(alice)).values()];
    expect(paraIds.length).toBe(2);
    expect(threadEntryParaIds(packageOf(alice)).sort()).toEqual([...paraIds].sort());
    // A view of shared state as a session reads it, with a stale set of comments: a pass
    // that showed none of them, so every entry looks like an orphan without the fallback.
    const registry = new DocumentRegistry(recordsOf(alice));
    try {
      const roots = registry
        .partEntries()
        .map((entry) => entry.rootLogicalId)
        .filter((rootId) => isThreadPartRoot(registry, rootId));
      const emitted: SharedEffect[] = [];
      const incoming = paraIds.map(
        (value) =>
          ({
            kind: 'setAttribute',
            logicalId: 'paragraph',
            qname: { namespaceUri: W14, localName: 'paraId', prefix: 'w14' },
            value,
          }) as unknown as SharedEffect
      );
      const raw = new JournalProjection(registry);
      // The fallback reads the adopted comment too, as the materializer shows it.
      expect([...sharedCommentParaIds(registry, raw)].sort()).toEqual([...paraIds].sort());
      releaseOrphanEntries(
        registry,
        raw,
        incoming,
        { keys: new Set(), roots: new Set(roots), orphans: null },
        (effect) => emitted.push(effect)
      );
      expect(emitted).toEqual([]);
    } finally {
      registry.destroy();
    }
  });
});
