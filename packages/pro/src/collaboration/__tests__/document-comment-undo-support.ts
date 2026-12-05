/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Room, participants, and package reads for the comment undo tests.

import { afterEach, expect } from 'bun:test';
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

export const DOCUMENT_ID = 'comment-undo-replies-room';
export const BODY: StoryScope = { kind: 'body' };
export const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
export const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const OD =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
export const COMMENTS_PART = '/word/comments.xml';

export const DOCUMENT = zipSync({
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

export const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
export const W15 = 'http://schemas.microsoft.com/office/word/2012/wordml';
export const RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/**
 * A file whose only comment is a reply to a paraId that no comment holds. `extra` goes into the
 * thread part, such as a live entry for that missing parent.
 */
export function danglingReply(extra = ''): Uint8Array {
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

export const DANGLING_REPLY = danglingReply();
/** The same reply, with a live thread entry for the parent paraId that no comment holds. */
export const SEEDED_PARENT_ENTRY = danglingReply('<w15:commentEx w15:paraId="0000000F"/>');

export interface Peer {
  readonly ydoc: Y.Doc;
  readonly awareness: Awareness;
  readonly room: DocumentCollaborationHandle;
  readonly store: TreePackageStore;
  readonly port: ReturnType<typeof createCollaborationDocumentPort>;
  readonly detach: () => void;
}

export const opened: Peer[] = [];
export const relays: (() => void)[] = [];

afterEach(() => {
  for (const stop of relays.splice(0)) stop();
  for (const peer of opened.splice(0)) {
    peer.detach();
    peer.room.destroy();
    peer.awareness.destroy();
    peer.ydoc.destroy();
  }
});

export function attachPeer(
  ydoc: Y.Doc,
  awareness: Awareness,
  room: DocumentCollaborationHandle
): Peer {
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

export async function host(document: Uint8Array = DOCUMENT): Promise<Peer> {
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
export const members: Peer[] = [];
/** While set, updates wait here, so edits made meanwhile are concurrent. */
let held: { readonly from: Peer; readonly update: Uint8Array }[] | null = null;

export function deliver(from: Peer, update: Uint8Array): void {
  for (const other of members) if (other !== from) Y.applyUpdate(other.ydoc, update, 'relay');
}

/** Hold every update until `release`. */
export function hold(): void {
  held = [];
}

export function release(): void {
  const waiting = held ?? [];
  held = null;
  for (const { from, update } of waiting) deliver(from, update);
}

export function connect(peer: Peer): void {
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
export async function join(from: Peer, name: string): Promise<Peer> {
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
export async function room(document: Uint8Array = DOCUMENT): Promise<Peer[]> {
  const alice = await host(document);
  connect(alice);
  return [alice, await join(alice, 'bob'), await join(alice, 'carol')];
}

export function flush(peers: readonly Peer[]): void {
  for (const peer of peers) peer.port.flushPendingJournals();
}

/** End the peer's current undo step, so its next edit undoes on its own. */
export function stopCapturing(peer: Peer): void {
  (peer.room.session as unknown as { undoManager: Y.UndoManager }).undoManager.stopCapturing();
}

/** The id of the body paragraph at `index` in `store`. */
export function paragraphIdIn(store: TreePackageStore, index: number): string {
  const ids: string[] = [];
  walk(store.bodyStore().part.root, (node) => {
    if (node.kind === 'paragraph') ids.push(node.id);
  });
  const id = ids[index];
  if (!id) throw new Error(`no paragraph at ${index}`);
  return id;
}

export function paragraphId(peer: Peer, index: number): string {
  return paragraphIdIn(peer.store, index);
}

export function comment(peer: Peer, paragraph: number, text: string, replyTo?: string): string {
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

export function walk(node: OoxmlNode, visit: (node: OoxmlNode) => void): void {
  visit(node);
  if (node.kind === 'textValue') return;
  for (const child of node.children) walk(child, visit);
}

export function wmlId(node: OoxmlNode): string | undefined {
  if (node.kind === 'textValue') return undefined;
  return node.attributes.find((entry) => entry.localName === 'id' && entry.namespaceUri === W)
    ?.value;
}

export function packageOf(peer: Peer): OoxmlPackage {
  return peer.store.currentPackage();
}

/** The comment ids in the comments part, in order. */
export function commentIds(pkg: OoxmlPackage): string[] {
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
export function markerIds(pkg: OoxmlPackage): string[] {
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
export function commentParaIds(pkg: OoxmlPackage): Set<string> {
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
export function threadEntries(pkg: OoxmlPackage): { paraId: string; parent?: string }[] {
  const part = pkg.parts.get(commentsExtendedPartNameOf(pkg, pkg.mainDocumentPart));
  if (!part) return [];
  return [...threadStateOfPart(part).entries()].map(([paraId, state]) => ({
    paraId: paraId.toUpperCase(),
    ...(state.parentParaId === undefined ? {} : { parent: state.parentParaId.toUpperCase() }),
  }));
}

/** No marker, reply, or thread entry names a comment that the package does not hold. */
export function expectNoOrphans(peer: Peer): void {
  const pkg = packageOf(peer);
  const comments = commentIds(pkg);
  expect(markerIds(pkg)).toEqual([...comments].sort());
  const paraIds = commentParaIds(pkg);
  for (const entry of threadEntries(pkg)) {
    expect(paraIds.has(entry.paraId)).toBe(true);
    if (entry.parent !== undefined) expect(paraIds.has(entry.parent)).toBe(true);
  }
}

export function expectConverged(peers: readonly Peer[]): void {
  const [first, ...rest] = peers.map(packageOf);
  for (const pkg of rest) {
    expect(packageFingerprint(pkg)).toBe(packageFingerprint(first!));
    expect(saveReopenDigest(pkg)).toEqual(saveReopenDigest(first!));
  }
}

/** Every comment accepts a resolve and a reopen, and Bob can then delete them all. */
export function expectEditable(peers: readonly Peer[]): void {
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
export async function expectSavedAndJoined(
  peers: readonly Peer[],
  noOrphans = true
): Promise<Peer> {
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
export function remove(peer: Peer, ...ids: string[]): void {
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
export function type(peer: Peer, paragraph: number, text: string): void {
  const result = peer.store.transact(BODY, (context) => {
    context.apply({ op: 'insertText', paragraphId: paragraphId(peer, paragraph), offset: 0, text });
  });
  if (!result.ok) throw new Error(result.detail ?? result.reason);
  peer.port.flushPendingJournals();
}

export function sorted(ids: readonly string[]): string[] {
  return [...ids].sort();
}
