// The comment ids one package store has seen, for `nextCommentId`.
//
// ECMA-376 Part 1, 17.13.4.2 (`comment`, `CT_Comment`) makes `@w:id` a unique identifier for the
// annotation. Under collaboration a deleted comment can come back through undo on any peer, and
// a peer that is offline keeps it until it syncs, so the current package does not show every id
// that is still in use. The store records the ids of every comments part it opens with and every
// comments part a published change brings (a local write, undo, redo, or a remote apply), so a
// new comment does not take the id of a comment that was deleted while the store was open.
//
// The set starts when the store opens. Ids that were deleted before that are not in it. The
// shared collaboration state does not keep a readable copy of deleted comments on every replica
// (deleted content can be garbage collected), so it cannot seed the set.

import { WML_NAMESPACE_URI, type OoxmlPart } from '../package/ooxml-tree.ts';
import type { OoxmlPackage } from '../package/ooxml-package.ts';
import { liveCommentIds } from './comment-id-mint.ts';

interface CommentIdHistory {
  readonly ids: Set<string>;
  /** Parts already scanned. Parts are immutable, so an unchanged part is skipped by identity. */
  readonly scanned: WeakSet<OoxmlPart>;
}

const histories = new WeakMap<object, CommentIdHistory>();

function isCommentsPart(part: OoxmlPart): boolean {
  return part.root.localName === 'comments' && part.root.namespaceUri === WML_NAMESPACE_URI;
}

function record(history: CommentIdHistory, pkg: OoxmlPackage): void {
  for (const part of pkg.parts.values()) {
    if (history.scanned.has(part) || !isCommentsPart(part)) continue;
    history.scanned.add(part);
    for (const id of liveCommentIds(part)) history.ids.add(id);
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
  const history: CommentIdHistory = { ids: new Set(), scanned: new WeakSet() };
  histories.set(store, history);
  record(history, store.currentPackage());
  store.subscribe(() => record(history, store.currentPackage()));
  return history;
}

/** The comment ids `store` has seen or minted. Mutable: the mint adds the id it hands out. */
export function seenCommentIds(store: ObservablePackageStore): Set<string> {
  const history = trackCommentIds(store);
  record(history, store.currentPackage());
  return history.ids;
}
