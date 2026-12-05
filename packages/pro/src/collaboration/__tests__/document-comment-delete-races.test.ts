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
const CLIENT_IDS: Record<string, number> = { alice: 1001, bob: 2002, carol: 3003, dave: 4004 };

async function openPeer(name: string, host?: Peer): Promise<Peer> {
  const ydoc = new Y.Doc();
  ydoc.clientID = CLIENT_IDS[name]!;
  const awareness = new Awareness(ydoc);
  if (host) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(host.ydoc), 'join');
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: DOCUMENT_ID,
    identity: { actorId: name, name },
    bootstrap: host ? { kind: 'join', timeoutMs: 5_000 } : { kind: 'create', document: DOCUMENT },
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

/** The comment is gone and every thread entry names a comment the package still holds. */
function expectDeletedWithoutOrphans(pkg: OoxmlPackage, deletedId: string): void {
  const comments = commentParaIds(pkg);
  expect(comments.has(deletedId)).toBe(false);
  const live = new Set(comments.values());
  const entries = threadEntryParaIds(pkg);
  expect(entries.filter((paraId) => !live.has(paraId))).toEqual([]);
  expect(new Set(entries).size).toBe(entries.length);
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
  if (race === 'second reply') comment(alice, 'first reply', target);
  flush(alice, bob, carol);
  bobWire.pause();
  carolWire.pause();
  expect(deletePackageComments(bob.store, [{ commentId: target }])).toBe(true);
  flush(bob);
  if (race === 'resolve') {
    expect(setPackageCommentResolved(carol.store, target, true).ok).toBe(true);
    flush(carol);
  } else {
    comment(carol, `${race} from carol`, target);
  }
  for (const name of order) {
    (name === 'bob' ? bobWire : carolWire).resume();
    flush(alice, bob, carol);
  }
  const peers = [alice, bob, carol];
  for (const peer of peers) {
    expect(peer.room.session.status()).toBe('ready');
    expectDeletedWithoutOrphans(packageOf(peer), target);
  }
  const fingerprint = packageFingerprint(packageOf(alice));
  for (const peer of [bob, carol]) {
    expect(packageFingerprint(packageOf(peer))).toBe(fingerprint);
    expect(saveReopenDigest(packageOf(peer))).toEqual(saveReopenDigest(packageOf(alice)));
  }
  // The saved file holds no thread entry for the deleted comment either.
  const reopened = readOoxmlPackage(writeOoxmlPackage(packageOf(alice)));
  if (!reopened.ok) throw new Error(reopened.reason);
  expectDeletedWithoutOrphans(reopened.package, target);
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
