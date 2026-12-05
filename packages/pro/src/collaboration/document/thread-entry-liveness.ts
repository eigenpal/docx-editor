/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Which comments a thread entry (`w15:commentEx`) can still belong to.
 *
 * A thread entry names its comment by the `w14:paraId` of the comment's last paragraph. A peer
 * that deletes a comment offline removes only the entries it saw, so an entry another peer
 * wrote at the same time can outlive its comment (`orphanThreadEntry`). The materializer reads
 * the comments it shows here, after it adopts the members of a comments part that lost a
 * concurrent create, and lays out the thread parts with that set. The journal projection reads
 * the same set back from the materializer (`ShownTree.liveThreadKeys`), so a local edit maps to
 * the entries the editor shows.
 */

import {
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import type { LogicalId } from './identity.ts';
import type { DocumentRegistry } from './registry.ts';
import type { JournalProjection } from './journal-projection.ts';
import type { SharedEffect } from './shared-effect.ts';
import {
  orphanThreadEntry,
  sharedChildShell,
  singletonParentKind,
  threadEntryKey,
  type LiveThreadKeys,
} from './singleton-children.ts';

const W14_NAMESPACE_URI = 'http://schemas.microsoft.com/office/word/2010/wordml';

/** The `w14:paraId` of a comment's last paragraph, as the thread index keys it, or null. */
function commentParaId(comment: OoxmlNode): string | null {
  if (comment.kind !== 'comment') return null;
  for (let index = comment.children.length - 1; index >= 0; index -= 1) {
    const child = comment.children[index]!;
    if (child.kind !== 'paragraph') continue;
    const paraId = child.attributes.find(
      (entry) => entry.namespaceUri === W14_NAMESPACE_URI && entry.localName === 'paraId'
    );
    return paraId === undefined ? null : threadEntryKey(paraId.value);
  }
  return null;
}

/**
 * The paraIds of the comments in every comments part (ECMA-376 §17.13.4.6, `CT_Comments`) of
 * one materialized package. Each `w:comment` (§17.13.4.2, `CT_Comment`) is a direct child of
 * the part root. `w14:paraId` is an extension that ECMA-376 does not define.
 */
export class LiveCommentParaIds {
  private roots: readonly OoxmlElement[] = [];
  private keys: ReadonlySet<string> = new Set();

  /** The set for these parts. The same set again while no comments part root changed. */
  of(parts: Iterable<OoxmlPart>): ReadonlySet<string> {
    const roots: OoxmlElement[] = [];
    for (const part of parts) {
      const root = part.root;
      if (root.namespaceUri === WML_NAMESPACE_URI && root.localName === 'comments')
        roots.push(root);
    }
    if (roots.length === this.roots.length && roots.every((root, at) => root === this.roots[at])) {
      return this.keys;
    }
    const keys = new Set<string>();
    for (const root of roots) {
      for (const child of root.children) {
        const key = commentParaId(child);
        if (key !== null) keys.add(key);
      }
    }
    this.roots = roots;
    this.keys = keys;
    return keys;
  }
}

/**
 * The keys a journal projection hides no thread entry for: the ones the tree shows, and the
 * paraIds of the entries that the journal creates, which show once it applies.
 */
export function journalLiveKeys(
  shown: () => LiveThreadKeys,
  created: ReadonlyMap<LogicalId, string>
): () => LiveThreadKeys {
  let base: LiveThreadKeys = null;
  let size = -1;
  let keys: LiveThreadKeys = null;
  return () => {
    const now = shown();
    if (now === null || created.size === 0) return now;
    if (now !== base || created.size !== size) {
      base = now;
      size = created.size;
      keys = new Set([...now, ...created.values()]);
    }
    return keys;
  };
}

/**
 * Delete the thread entries that the tree hides as orphans, for each paraId that `incoming`
 * gives a paragraph.
 *
 * A new comment can take the paraId of a deleted one, because the editor no longer shows the
 * entry that keeps it in use. The hidden entry would then show again for the new comment,
 * with the deleted comment's state. The journal that gives out the paraId deletes it first.
 */
export function releaseOrphanEntries(
  registry: DocumentRegistry,
  raw: JournalProjection,
  incoming: readonly SharedEffect[],
  live: LiveThreadKeys,
  emit: (effect: SharedEffect) => void
): void {
  if (live === null) return;
  const keys = new Set<string>();
  for (const effect of incoming) {
    if (effect.kind !== 'setAttribute' || effect.value === null) continue;
    const { namespaceUri, localName } = effect.qname;
    if (namespaceUri === W14_NAMESPACE_URI && localName === 'paraId') {
      keys.add(threadEntryKey(effect.value));
    }
  }
  if (keys.size === 0) return;
  for (const entry of registry.partEntries()) {
    const root = raw.node(entry.rootLogicalId);
    if (!root || root.isText || !isThreadPartRoot(registry, entry.rootLogicalId)) continue;
    const children = [...root.children];
    for (let at = children.length - 1; at >= 0; at -= 1) {
      const shell = sharedChildShell(registry, children[at]!);
      if (!shell?.key || !keys.has(shell.key)) continue;
      if (!orphanThreadEntry(children[at]!, shell, live)) continue;
      emit({
        kind: 'spliceChildren',
        parentLogicalId: entry.rootLogicalId,
        start: at,
        deleteCount: 1,
        childLogicalIds: [],
      });
    }
  }
}

/** Whether a part root in shared state is a thread part (`w15:commentsEx`). */
export function isThreadPartRoot(registry: DocumentRegistry, rootId: LogicalId): boolean {
  const shell = sharedChildShell(registry, rootId);
  return (
    shell !== null &&
    singletonParentKind(shell.kind, shell.namespaceUri, shell.localName) === 'commentThreads'
  );
}

/** Whether two key sets hold the same keys. */
export function sameKeys(left: ReadonlySet<string> | null, right: ReadonlySet<string>): boolean {
  if (left === right) return true;
  if (left === null || left.size !== right.size) return false;
  for (const key of right) if (!left.has(key)) return false;
  return true;
}
