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
  commentsOfPart,
  isValidParaId,
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import { idOf, replicaOfLogicalId, type LogicalId } from './identity.ts';
import type { DocumentRegistry } from './registry.ts';
import type { JournalProjection } from './journal-projection.ts';
import type { SharedEffect } from './shared-effect.ts';
import { W15_NAMESPACE_URI } from './materialize-part-members.ts';
import { attributeMapKey, namespaceIdOf, unpackAttributeValue } from './schema.ts';
import {
  isThreadEntry,
  orphanThreadEntry,
  sharedChildShell,
  singletonParentKind,
  threadEntryKey,
  type LiveThreadKeys,
} from './singleton-children.ts';

/** No core entry point exports the `w14` namespace, so the paraId writes name it here. */
const W14_NAMESPACE_URI = 'http://schemas.microsoft.com/office/word/2010/wordml';

/**
 * The paraIds of the comments in every comments part (ECMA-376 §17.13.4.6, `CT_Comments`) of
 * one materialized package, read as the core comment index reads each `w:comment` (§17.13.4.2,
 * `CT_Comment`), wrappers included. `w14:paraId` is an extension that ECMA-376 does not define.
 */
export class LiveCommentParaIds {
  private parts: readonly OoxmlPart[] = [];
  private keys: ReadonlySet<string> = new Set();

  /** The set for these parts. The same set again while no comments part root changed. */
  of(parts: Iterable<OoxmlPart>): ReadonlySet<string> {
    const comments: OoxmlPart[] = [];
    for (const part of parts) {
      const root = part.root;
      if (root.namespaceUri === WML_NAMESPACE_URI && root.localName === 'comments') {
        comments.push(part);
      }
    }
    const same =
      comments.length === this.parts.length &&
      comments.every((part, at) => part.root === this.parts[at]!.root);
    if (same) return this.keys;
    const keys = new Set<string>();
    for (const part of comments) {
      for (const record of commentsOfPart(part)) {
        if (record.paraId !== undefined && isValidParaId(record.paraId)) {
          keys.add(threadEntryKey(record.paraId));
        }
      }
    }
    this.parts = comments;
    this.keys = keys;
    return keys;
  }
}

/**
 * How the thread parts show their entries, for the comments that the comments parts show.
 *
 * A pass reads the comments (`begin`) before it lays out the thread parts with `layout`, and
 * `commit`s that set only when the pass completes. A pass that fails then leaves the last
 * complete set, and the next pass lays out the thread parts again.
 */
export class ThreadEntryView {
  private readonly comments = new LiveCommentParaIds();
  private readonly stripped = new WeakMap<OoxmlElement, OoxmlElement>();
  /** The comment paraIds of the last complete pass, which the journal projection reads. */
  shown: LiveThreadKeys = null;
  /** The comment paraIds this pass lays out the thread parts with. */
  layout: LiveThreadKeys = null;

  /** Read the comments the built parts show. True when the thread parts must lay out again. */
  begin(parts: ReadonlyMap<string, OoxmlPart>): boolean {
    const live = this.comments.of(parts.values());
    this.layout = live;
    return !sameKeys(this.shown, live);
  }

  commit(): void {
    this.shown = this.layout;
  }

  /**
   * Show each thread part without a `w15:paraIdParent` that names no shown comment, on an entry
   * that a participant wrote. A reply that a participant adds while another deletes its parent
   * offline keeps a parent that is gone. The reply then reads as a comment of its own, in the
   * editor and in the saved file. An undo of the delete shows the parent again. `onPart` gets
   * each part whose root changed.
   */
  project(parts: Map<string, OoxmlPart>, onPart: (part: OoxmlPart) => void): void {
    const live = this.layout;
    if (live === null) return;
    for (const [name, part] of parts) {
      let children: OoxmlNode[] | null = null;
      part.root.children.forEach((child, at) => {
        const next = child.kind === 'textValue' ? child : this.withoutGoneParent(child, live);
        if (next !== child) (children ??= part.root.children.slice())[at] = next;
      });
      if (children === null) continue;
      const root = Object.freeze({ ...part.root, children: Object.freeze(children) });
      const next = Object.freeze({ ...part, root }) as OoxmlPart;
      parts.set(name, next);
      onPart(next);
    }
  }

  private withoutGoneParent(entry: OoxmlElement, live: ReadonlySet<string>): OoxmlElement {
    if (!isThreadEntry(entry) || replicaOfLogicalId(idOf(entry)) === null) return entry;
    const at = entry.attributes.findIndex(
      (attribute) =>
        attribute.namespaceUri === W15_NAMESPACE_URI && attribute.localName === 'paraIdParent'
    );
    if (at < 0 || live.has(threadEntryKey(entry.attributes[at]!.value))) return entry;
    const known = this.stripped.get(entry);
    if (known) return known;
    const attributes = Object.freeze(entry.attributes.filter((_, index) => index !== at));
    const next = Object.freeze({ ...entry, attributes }) as OoxmlElement;
    this.stripped.set(entry, next);
    return next;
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
 * It also takes the `w15:paraIdParent` that names that paraId off a reply whose parent is
 * gone. It cannot delete an entry that it has not received: an entry another participant writes
 * offline for the deleted comment still shows for a new comment with the same paraId.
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
  // Only a key that no comment shows can name a hidden entry.
  if (![...keys].some((key) => !live.has(key))) return;
  for (const entry of registry.partEntries()) {
    const root = raw.node(entry.rootLogicalId);
    if (!root || root.isText || !isThreadPartRoot(registry, entry.rootLogicalId)) continue;
    const children = [...root.children];
    for (let at = children.length - 1; at >= 0; at -= 1) {
      const id = children[at]!;
      const shell = sharedChildShell(registry, id);
      if (!shell?.key) continue;
      const parent = goneParentOf(registry, id, live);
      // A reply whose parent is gone would join the thread of the new comment.
      if (parent !== null && keys.has(parent) && isThreadEntry(shell)) {
        emit({ kind: 'setAttribute', logicalId: id, qname: PARENT, value: null });
      }
      if (!keys.has(shell.key) || !orphanThreadEntry(id, shell, live)) continue;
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

const PARENT = { namespaceUri: W15_NAMESPACE_URI, localName: 'paraIdParent' } as const;

/** The `w15:paraIdParent` key of a peer's entry in shared state when no comment shows it. */
function goneParentOf(registry: DocumentRegistry, id: LogicalId, live: ReadonlySet<string>) {
  if (replicaOfLogicalId(id) === null) return null;
  const stored = registry.schema.attributes.get(
    attributeMapKey(id, namespaceIdOf(W15_NAMESPACE_URI), 'paraIdParent')
  );
  if (typeof stored !== 'string') return null;
  const key = threadEntryKey(unpackAttributeValue(stored).value);
  return live.has(key) ? null : key;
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
