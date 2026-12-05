// The comment ids one package store has seen, for `nextCommentId`.
//
// ECMA-376 Part 1, 17.13.4.2 (`comment`, `CT_Comment`) makes `@w:id` a unique identifier for the
// annotation. Under collaboration a deleted comment can come back through undo on any peer, and
// a peer that is offline keeps it until it syncs, so the current package does not show every id
// that is still in use. The store records the ids of every comments part it opens with and every
// comments part a published change brings (a local write, undo, redo, or a remote apply), so a
// new comment does not take the id of a comment that was deleted while the store was open.
//
// The set starts when the store opens, and it holds only the comments parts that the store
// sees. Two cases stay open:
// - An id that was deleted before the store opened is not in it. A participant that reopens
//   the room with the same actor can take that id again.
// - A session of the same actor that is offline and receives the add and the delete of a
//   comment in one sync batch never sees that comment, and can take its id.
// In both cases another participant's undo can then bring back a second comment with the id.
// The shared collaboration state cannot seed the set: deleted content can be garbage collected,
// so it is not readable on every replica.

import { WML_NAMESPACE_URI, type OoxmlPart } from '../package/ooxml-tree.ts';
import type { OoxmlPackage } from '../package/ooxml-package.ts';
import { liveCommentIds } from './comment-id-mint.ts';

interface CommentIdHistory {
  readonly ids: Set<string>;
  /** Parts already scanned. Parts are immutable, so an unchanged part is skipped by identity. */
  readonly scanned: WeakSet<OoxmlPart>;
  /** Names of the comments parts found so far, and the part count of the last full walk. */
  readonly names: Set<string>;
  partCount: number;
}

const histories = new WeakMap<object, CommentIdHistory>();

function isCommentsPart(part: OoxmlPart): boolean {
  return part.root.localName === 'comments' && part.root.namespaceUri === WML_NAMESPACE_URI;
}

function scan(history: CommentIdHistory, name: string, part: OoxmlPart): void {
  if (history.scanned.has(part) || !isCommentsPart(part)) return;
  history.scanned.add(part);
  history.names.add(name);
  for (const id of liveCommentIds(part)) history.ids.add(id);
}

/**
 * Most publishes change no comments part. They cost one lookup per known comments part. A walk
 * over every part runs only when the part count changes, which is how a comments part appears.
 */
function record(history: CommentIdHistory, pkg: OoxmlPackage): void {
  if (pkg.parts.size !== history.partCount) {
    history.partCount = pkg.parts.size;
    for (const [name, part] of pkg.parts) scan(history, name, part);
    return;
  }
  for (const name of history.names) {
    const part = pkg.parts.get(name);
    if (part) scan(history, name, part);
  }
}

interface ObservablePackageStore {
  currentPackage(): OoxmlPackage;
  subscribe(listener: () => void): () => void;
}

/**
 * Start recording the comment ids of `store`. The package store calls this once, when it opens.
 * The subscription lives as long as the store: both are released together.
 */
export function trackCommentIds(store: ObservablePackageStore): CommentIdHistory {
  const existing = histories.get(store);
  if (existing) return existing;
  const history: CommentIdHistory = {
    ids: new Set(),
    scanned: new WeakSet(),
    names: new Set(),
    partCount: -1,
  };
  histories.set(store, history);
  record(history, store.currentPackage());
  store.subscribe(() => record(history, store.currentPackage()));
  return history;
}

/** The comment ids `store` has seen, including the ids it minted. */
export function seenCommentIds(store: ObservablePackageStore): Set<string> {
  const history = trackCommentIds(store);
  record(history, store.currentPackage());
  return history.ids;
}

/** Record an id that an add on `store` committed. */
export function recordMintedCommentId(store: ObservablePackageStore, id: string): void {
  trackCommentIds(store).ids.add(id);
}
