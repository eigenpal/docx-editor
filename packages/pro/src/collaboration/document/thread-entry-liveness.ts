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
 * concurrent create, and lays out the thread part roots with that set. The journal projection
 * reads the same set back from the materializer (`ShownTree.shownThreadEntries`), so a local
 * edit maps to the entries the editor shows.
 *
 * A reply that a peer adds while another deletes its parent offline keeps its entry, with a
 * `w15:paraIdParent` that names the deleted comment. That link stays in view: the thread index
 * reads the reply as a comment of its own, and a new comment does not take that paraId.
 */

import {
  commentsOfPart,
  isValidParaId,
  WML_NAMESPACE_URI,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import type { LogicalId } from './identity.ts';
import type { DocumentRegistry } from './registry.ts';
import type { JournalProjection } from './journal-projection.ts';
import type { SharedEffect } from './shared-effect.ts';
import { attributeMapKey, namespaceIdOf, unpackAttributeValue } from './schema.ts';
import {
  orphanThreadEntry,
  sharedChildShell,
  singletonParentKind,
  threadEntryKey,
  type ChildShell,
  type LiveThreadKeys,
  type ShownThreadEntries,
} from './singleton-children.ts';

/** A comments part nests a comment in wrappers this deep at most, as the walk reads it. */
const MAX_COMMENT_DEPTH = 64;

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
 * A pass reads the comments (`begin`) before it lays out the thread part roots with
 * `layoutFor`, and `commit`s that set only when the pass completes. A pass that fails then
 * leaves the last complete set, and the next pass lays out the thread parts again. Only a
 * thread part root takes the rule: a `w15:commentsEx` element nested in another part is
 * content, and every replica shows it as it is.
 */
export class ThreadEntryView {
  private readonly comments = new LiveCommentParaIds();
  private keys: LiveThreadKeys = null;
  private roots: ReadonlySet<LogicalId> = new Set();
  /** The keys of the orphan entries that each thread part root hides. */
  private readonly hidden = new Map<LogicalId, ReadonlySet<string>>();
  /** The thread entries of the last complete pass, which the journal projection reads. */
  shown: ShownThreadEntries | null = null;
  /** Whether the last pass committed. A pass that fails can leave an orphan unnoted. */
  private settled = false;
  private unsettled: ShownThreadEntries | null = null;

  /** A pass starts. Until it commits, `read` gives no orphan keys. */
  start(): void {
    this.settled = false;
  }

  /** Read the comments the built parts show. True when the thread parts must lay out again. */
  begin(parts: ReadonlyMap<string, OoxmlPart>, roots: readonly LogicalId[]): boolean {
    const live = this.comments.of(parts.values());
    this.keys = live;
    this.roots = new Set(roots);
    for (const id of [...this.hidden.keys()]) if (!this.roots.has(id)) this.hidden.delete(id);
    return !sameKeys(this.shown?.keys ?? null, live);
  }

  /** The keys this pass lays out the children of `parentId` with, or null for any other parent. */
  layoutFor(parentId: LogicalId): LiveThreadKeys {
    return this.roots.has(parentId) ? this.keys : null;
  }

  /**
   * Note the orphan entries among the children that a thread part root hides. A rebuild of the
   * root replaces what it noted before; the members it adopts after that `add` to it.
   */
  noteHidden(
    rootId: LogicalId,
    hiddenIds: readonly LogicalId[],
    shellOf: (id: LogicalId) => ChildShell | null,
    add: boolean
  ): void {
    const keys = this.layoutFor(rootId);
    if (!keys) return;
    const orphans = new Set(add ? (this.hidden.get(rootId) ?? []) : []);
    for (const id of hiddenIds) {
      const shell = shellOf(id);
      if (shell?.key && orphanThreadEntry(id, shell, keys)) orphans.add(shell.key);
    }
    this.hidden.set(rootId, orphans);
  }

  commit(): void {
    if (this.keys === null) return;
    const orphans = new Set<string>();
    for (const keys of this.hidden.values()) for (const key of keys) orphans.add(key);
    this.shown = { keys: this.keys, roots: this.roots, orphans };
    this.settled = true;
  }

  /**
   * The shown entries for a journal projection. The orphan keys are known only when the last
   * pass committed and shared state has not changed since (`pending` is false). Otherwise the
   * reader scans shared state, which also holds the entries no pass has hidden yet.
   */
  read(pending: boolean): ShownThreadEntries | null {
    const shown = this.shown;
    if (shown === null || (this.settled && !pending)) return shown;
    if (this.unsettled?.keys !== shown.keys || this.unsettled.roots !== shown.roots) {
      this.unsettled = { ...shown, orphans: null };
    }
    return this.unsettled;
  }
}

/**
 * The keys a journal projection hides no thread entry for, under one parent: the ones the
 * tree shows, and the paraIds of the entries that the journal creates, which show once it
 * applies. Null for a parent that is not a thread part root.
 */
export function journalLiveKeys(
  shown: () => ShownThreadEntries | null,
  created: ReadonlyMap<LogicalId, string>
): (parentId: LogicalId) => LiveThreadKeys {
  let base: ReadonlySet<string> | null = null;
  let size = -1;
  let keys: LiveThreadKeys = null;
  return (parentId) => {
    const now = shown();
    if (now === null || !now.roots.has(parentId)) return null;
    if (created.size === 0) return now.keys;
    if (now.keys !== base || created.size !== size) {
      base = now.keys;
      size = created.size;
      keys = new Set([...now.keys, ...created.values()]);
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
 * It cannot delete an entry that it has not received: such an entry still shows for a new
 * comment with the same paraId. When the last pass is not known to be current, the journal
 * reads the comments that shared state holds now, so it never deletes the entry of a comment
 * that arrived after that pass.
 */
export function releaseOrphanEntries(
  registry: DocumentRegistry,
  raw: JournalProjection,
  incoming: readonly SharedEffect[],
  shown: ShownThreadEntries | null,
  emit: (effect: SharedEffect) => void
): void {
  const released = releasedKeys(shown, incoming, () => sharedCommentParaIds(registry, raw));
  if (released === null || shown === null) return;
  const { keys, live } = released;
  // Without known orphan keys, the thread parts in shared state, as an orphan can sit in a
  // part that no complete pass built.
  const roots =
    shown.orphans !== null
      ? shown.roots
      : registry
          .partEntries()
          .map((entry) => entry.rootLogicalId)
          .filter((rootId) => isThreadPartRoot(registry, rootId));
  for (const rootId of roots) {
    const root = raw.node(rootId);
    if (!root || root.isText) continue;
    const children = [...root.children];
    for (let at = children.length - 1; at >= 0; at -= 1) {
      const id = children[at]!;
      const shell = sharedChildShell(registry, id);
      if (!shell?.key) continue;
      if (!keys.has(shell.key) || !orphanThreadEntry(id, shell, live)) continue;
      emit({
        kind: 'spliceChildren',
        parentLogicalId: rootId,
        start: at,
        deleteCount: 1,
        childLogicalIds: [],
      });
    }
  }
}

/**
 * The paraIds that `incoming` gives paragraphs and that can name a hidden orphan entry, with
 * the comment paraIds that decide it, or null when none can.
 *
 * A settled pass knows its orphan keys, and its shown comments are current. A new paragraph's
 * paraId names no orphan, so it skips the scan. Otherwise the shown comments can be stale, so
 * `liveNow` reads the comments that shared state holds now, and only a key that no comment
 * holds there can name an orphan.
 */
export function releasedKeys(
  shown: ShownThreadEntries | null,
  incoming: readonly SharedEffect[],
  liveNow: () => ReadonlySet<string>
): { readonly keys: ReadonlySet<string>; readonly live: ReadonlySet<string> } | null {
  if (shown === null || shown.orphans?.size === 0) return null;
  const keys = new Set<string>();
  for (const effect of incoming) {
    if (effect.kind !== 'setAttribute' || effect.value === null) continue;
    const { namespaceUri, localName } = effect.qname;
    if (namespaceUri !== W14_NAMESPACE_URI || localName !== 'paraId') continue;
    const key = threadEntryKey(effect.value);
    if (shown.orphans ? shown.orphans.has(key) : !shown.keys.has(key)) keys.add(key);
  }
  if (keys.size === 0) return null;
  if (shown.orphans !== null) return { keys, live: shown.keys };
  const live = liveNow();
  for (const key of [...keys]) if (live.has(key)) keys.delete(key);
  return keys.size === 0 ? null : { keys, live };
}

/**
 * The paraIds of the comments that shared state holds now, read as `commentsOfPart` reads a
 * comments part (ECMA-376 §17.13.4.6, `CT_Comments`): the `w14:paraId` of the last paragraph
 * directly in each `w:comment` (§17.13.4.2, `CT_Comment`), through any wrapper.
 */
export function sharedCommentParaIds(
  registry: DocumentRegistry,
  raw: JournalProjection
): ReadonlySet<string> {
  const live = new Set<string>();
  const paraIdOf = (id: LogicalId): unknown =>
    registry.schema.attributes.get(attributeMapKey(id, namespaceIdOf(W14_NAMESPACE_URI), 'paraId'));
  const visit = (id: LogicalId, depth: number): void => {
    const node = raw.node(id);
    const shell = sharedChildShell(registry, id);
    if (!node || node.isText || !shell || depth > MAX_COMMENT_DEPTH) return;
    if (shell.kind !== 'comment') {
      for (const child of node.children) visit(child, depth + 1);
      return;
    }
    let last: LogicalId | undefined;
    for (const child of node.children) {
      const kind = sharedChildShell(registry, child)?.kind;
      if (kind === 'paragraph') last = child;
    }
    const paraId = last === undefined ? undefined : paraIdOf(last);
    if (typeof paraId !== 'string') return;
    const value = unpackAttributeValue(paraId).value;
    if (isValidParaId(value)) live.add(threadEntryKey(value));
  };
  for (const entry of registry.partEntries()) {
    const shell = sharedChildShell(registry, entry.rootLogicalId);
    if (shell?.namespaceUri !== WML_NAMESPACE_URI || shell.localName !== 'comments') continue;
    visit(entry.rootLogicalId, 0);
  }
  return live;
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
