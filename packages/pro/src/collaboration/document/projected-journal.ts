/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import * as Y from 'yjs';
import { projectedTextTarget, withProjectedTarget } from './projected-text-target.ts';
import type { CanonicalPrimitiveJournal } from '@docx-editor.dev/core/collaboration/replication';
import { validateEffect, type ApplyJournalResult } from './journal.ts';
import { JournalProjection, projectEffect } from './journal-projection.ts';
import {
  recordSplitTextSources,
  splitProductsOf,
  type SplitTextRecordingRegistry,
} from './split-text-recording.ts';
import { SplitTextSources, type SplitTextRange } from './split-text-sources.ts';
import { captureInsertionBoundary } from './split-text-boundaries.ts';
import {
  MERGED_KINDS,
  isThreadEntry,
  orphanThreadEntry,
  sharedChildShell,
  singletonLayout,
  threadEntryKey,
  threadEntryResolved,
  type ChildShell,
  type ShownThreadEntries,
} from './singleton-children.ts';
import { isW15Attribute, threadEntryCopiesOf } from './thread-entry-copies.ts';
import { journalLiveKeys, releaseOrphanEntries } from './thread-entry-liveness.ts';
import { PACKAGE_NODES_KEY, NODE_TEXT_FIELD, makeTextRecord, type SharedRecord } from './schema.ts';
import { splitWinnerOrder } from './split-dedup.ts';
import { splitSiblingOrder, type SiblingRanks } from './split-sibling-order.ts';
import { markPropertiesEnd, splitMarkMoves } from './split-mark-moves.ts';
import { typedInsertOf, type TypedInsert } from './paragraph-text-typing.ts';
import type { DocumentRegistry } from './registry.ts';
import type { LogicalId } from './identity.ts';
import { sharedEffect, type SharedEffect, type SharedNodeDescriptor } from './shared-effect.ts';
import { routeInlineEffects, type InlinePlan } from './paragraph-text-writer.ts';

type ProjectionRefusal = Extract<ApplyJournalResult, { readonly ok: false }>;

interface TextSplice {
  readonly start: number;
  readonly deleted: number;
  readonly inserted: string;
  readonly keepBoundary: boolean;
  readonly ambiguousBoundary: boolean;
}
interface ProjectedRange extends Omit<SplitTextRange, 'text' | 'start' | 'end'> {
  start: number;
  end: number;
  revision: number;
}

function transformPosition(position: number, assoc: number, splice: TextSplice): number {
  if (splice.keepBoundary && position === splice.start) return position;
  const deleted =
    position <= splice.start ? position : Math.max(splice.start, position - splice.deleted);
  return deleted < splice.start || (deleted === splice.start && assoc < 0)
    ? deleted
    : deleted + splice.inserted.length;
}
type TextAction =
  | {
      readonly kind: 'splice';
      readonly effect: Extract<SharedEffect, { kind: 'spliceText' }>;
    }
  | {
      readonly kind: 'register';
      readonly product: LogicalId;
      readonly source: LogicalId;
      readonly start: number;
      readonly end: number;
    };

/**
 * A single aliased keystroke needs only one range read. Compound edits can delete an anchor
 * and later insert into its old gap: numeric offset arithmetic cannot reproduce Yjs's deleted
 * item ordering. Lazily replay those uncommon journals against a disposable Yjs snapshot.
 */
class TextCoordinates {
  private readonly ranges = new Map<LogicalId, ProjectedRange | null>();
  private readonly histories = new Map<LogicalId, TextSplice[]>();
  private readonly strings = new Map<LogicalId, string>();
  private readonly actions: TextAction[] = [];
  private shadow: { doc: Y.Doc; nodes: Y.Map<Y.Map<unknown>>; sources: SplitTextSources } | null =
    null;

  constructor(
    private readonly registry: DocumentRegistry,
    private readonly raw: JournalProjection
  ) {}

  range(id: LogicalId): ProjectedRange | null {
    if (this.shadow) {
      const range = this.shadow.sources.range(id);
      return range ? { ...range, revision: 0 } : null;
    }
    if (!this.ranges.has(id)) {
      const range = this.registry.splitTextRange(id);
      this.ranges.set(id, range ? { ...range, revision: 0 } : null);
    }
    const range = this.ranges.get(id)!;
    if (range) {
      const history = this.histories.get(range.sourceId) ?? [];
      while (range.revision < history.length) {
        const splice = history[range.revision]!;
        const deletesAnchor = (offset: number, assoc: number): boolean => {
          const at = assoc < 0 ? offset - 1 : offset;
          return at >= splice.start && at < splice.start + splice.deleted;
        };
        if (
          range.startAnchorDeleted ||
          range.endAnchorDeleted ||
          splice.ambiguousBoundary ||
          deletesAnchor(range.start, range.startAssoc) ||
          deletesAnchor(range.end, range.endAssoc)
        ) {
          this.ensureShadow();
          const exact = this.shadow!.sources.range(id);
          return exact ? { ...exact, revision: 0 } : null;
        }
        range.start = transformPosition(range.start, range.startAssoc, splice);
        range.end = transformPosition(range.end, range.endAssoc, splice);
        range.revision += 1;
      }
    }
    return range;
  }

  value(id: LogicalId): string {
    const range = this.range(id);
    if (range) return this.value(range.sourceId).slice(range.start, range.end);
    let value = this.strings.get(id);
    if (value === undefined) {
      value = this.registry.hasNode(id) ? this.registry.textOf(id).toString() : '';
      for (const splice of this.histories.get(id) ?? []) {
        value =
          value.slice(0, splice.start) +
          splice.inserted +
          value.slice(splice.start + splice.deleted);
      }
      this.strings.set(id, value);
    }
    return value;
  }

  apply(effect: Extract<SharedEffect, { kind: 'spliceText' }>): void {
    const target = projectedTextTarget(effect);
    const range = target ? this.range(target.logicalId) : null;
    const splice = {
      keepBoundary:
        target?.utf16Start === 0 && range?.startAssoc !== -1 && effect.insert.length > 0,
      ambiguousBoundary: range !== null && range.start === range.end && effect.insert.length > 0,
      start: effect.utf16Start,
      deleted: effect.deleteCount,
      inserted: effect.insert,
    };
    const history = this.histories.get(effect.logicalId) ?? [];
    history.push(splice);
    this.histories.set(effect.logicalId, history);
    const value = this.strings.get(effect.logicalId);
    if (value !== undefined)
      this.strings.set(
        effect.logicalId,
        value.slice(0, splice.start) + splice.inserted + value.slice(splice.start + splice.deleted)
      );
    const action: TextAction = { kind: 'splice', effect };
    this.actions.push(action);
    if (this.shadow) this.replay(action);
  }

  register(product: LogicalId, source: LogicalId, start: number, end: number): void {
    const inherited = this.range(source);
    const sourceId = inherited?.sourceId ?? source;
    const sourceStart = inherited?.start ?? 0;
    const length = inherited
      ? inherited.end - inherited.start
      : (this.raw.node(source)?.textLength ?? 0);
    // Match SplitTextSources.register exactly, including empty prefixes/suffixes:
    // their two endpoints can inherit the same outer sentinel or deleted anchor.
    const boundary = (offset: number, edge: 'start' | 'end') => {
      if (inherited && edge === 'end' && offset === length) {
        return { assoc: inherited.endAssoc, deleted: inherited.endAnchorDeleted };
      }
      if (inherited && offset === 0) {
        return { assoc: inherited.startAssoc, deleted: inherited.startAnchorDeleted };
      }
      if (inherited && offset === length) {
        return { assoc: inherited.endAssoc, deleted: inherited.endAnchorDeleted };
      }
      return { assoc: sourceStart + offset === 0 && edge === 'start' ? -1 : 0, deleted: false };
    };
    const first = boundary(start, 'start');
    const last = boundary(end, 'end');
    this.ranges.set(product, {
      sourceId,
      start: sourceStart + start,
      end: sourceStart + end,
      startAssoc: first.assoc,
      endAssoc: last.assoc,
      startAnchorDeleted: first.deleted,
      endAnchorDeleted: last.deleted,
      revision: this.histories.get(sourceId)?.length ?? 0,
    });
    const action: TextAction = { kind: 'register', product, source, start, end };
    this.actions.push(action);
    if (this.shadow) this.replay(action);
  }

  destroy(): void {
    this.shadow?.doc.destroy();
  }

  private ensureShadow(): void {
    if (this.shadow) return;
    const doc = new Y.Doc({ gc: false });
    const nodes = doc.getMap<Y.Map<unknown>>(PACKAGE_NODES_KEY);
    this.shadow = { doc, nodes, sources: new SplitTextSources(nodes, doc, this.registry.limits) };
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(this.registry.doc));
    // Only local simulation follows; matching the author also preserves Yjs insertion ordering.
    doc.clientID = this.registry.doc.clientID;
    this.shadow.sources.reset();
    for (const action of this.actions) this.replay(action);
  }

  private replay(action: TextAction): void {
    const shadow = this.shadow!;
    const ensureText = (id: LogicalId): Y.Text => {
      if (!shadow.nodes.has(id)) shadow.nodes.set(id, makeTextRecord(''));
      return shadow.nodes.get(id)!.get(NODE_TEXT_FIELD) as Y.Text;
    };
    if (action.kind === 'register') {
      ensureText(action.product);
      shadow.sources.register(action.product, action.source, action.start, action.end);
      return;
    }
    const { effect } = action;
    const target = projectedTextTarget(effect);
    const range = target ? shadow.sources.range(target.logicalId) : null;
    const text = range?.text ?? ensureText(effect.logicalId);
    const offset = target?.utf16Start ?? effect.utf16Start;
    const start = (range?.start ?? 0) + offset;
    const restore = captureInsertionBoundary(
      shadow.nodes,
      shadow.sources,
      target?.logicalId ?? effect.logicalId,
      range,
      offset,
      effect.insert
    );
    if (effect.deleteCount > 0) text.delete(start, effect.deleteCount);
    if (effect.insert.length > 0) text.insert(start, effect.insert);
    restore?.();
  }
}

/** The same lazy scratch model, with visible child lists and current source slice lengths. */
class VisibleJournalProjection extends JournalProjection {
  private readonly filtered = new Set<LogicalId>();
  constructor(
    private readonly shared: DocumentRegistry,
    private readonly visibleIndexes: (
      parentId: LogicalId,
      children: readonly LogicalId[]
    ) => number[],
    private readonly raw: JournalProjection,
    private readonly text: TextCoordinates,
    /** Children a winning property container shows from its hidden copies, after its own. */
    private readonly mergedOf: (id: LogicalId) => readonly LogicalId[] = () => [],
    /** The children a member part's root shows, adopted members included, in their order. */
    private readonly shownOf: (id: LogicalId) => readonly LogicalId[] | null = () => null
  ) {
    super(shared);
  }
  override node(id: LogicalId): ReturnType<JournalProjection['node']> {
    const node = super.node(id);
    if (node && !this.filtered.has(id)) {
      this.filtered.add(id);
      // A join survivor shows the children it adopts after its own, as the materializer
      // does, so a local edit's indexes and this projection count the same children.
      const adopted = [...this.shared.adoptedChildren(id), ...this.mergedOf(id)].filter(
        (child, at, all) => !node.children.includes(child) && all.indexOf(child) === at
      );
      const listed = adopted.length > 0 ? [...node.children, ...adopted] : node.children;
      const children = splitMarkMoves(this.shared).shownChildIds(id, listed);
      node.children =
        this.shownOf(id)?.slice() ??
        this.visibleIndexes(id, children).map((index) => children[index]!);
    }
    if (node?.isText) {
      const range = this.text.range(id);
      node.textLength = range
        ? range.end - range.start
        : (this.raw.node(id)?.textLength ?? node.textLength);
    }
    return node;
  }
}

/**
 * A journal in shared coordinates, and what it writes to paragraph texts. Apply passes the
 * plan on, so the journal is not routed a second time.
 */
export interface ProjectedJournal {
  readonly ok: true;
  readonly journal: CanonicalPrimitiveJournal;
  readonly plan: InlinePlan | null;
  /** Typing at one place, written straight to its paragraph's text (`typedInsertOf`). */
  readonly typed?: TypedInsert;
  /**
   * How many effects at the start of `journal` only list split proposals where they show
   * (`split-mark-moves.ts`). They change nothing anyone sees, so they publish outside undo.
   */
  readonly listed?: number;
}

/**
 * What the editor's tree shows, as the materializer last built it. A local journal addresses
 * that tree, so its projection reads it where shared state alone does not say. It is current
 * because the session publishes the shared view again after a local edit that renames or
 * moves what shared text shows, and a pass that does not install its tree leaves a refusal,
 * not lost content: the realign that follows rebuilds from shared state.
 */
export interface ShownTree {
  /** The children a member part's root shows, in order, or null. */
  shownPartChildren(rootId: LogicalId): readonly LogicalId[] | null;
  /** The node the tree shows `id` under, or null when it does not show it. */
  shownParentOf(id: LogicalId): LogicalId | null;
  /** The members a part root adopted and hides as repeats of ones it shows. */
  hiddenPartChildren?(rootId: LogicalId): readonly LogicalId[];
  /** The thread entries the tree shows, by thread part root (`ShownThreadEntries`). */
  shownThreadEntries?(): ShownThreadEntries | null;
}

const NOTHING_SHOWN: ShownTree = { shownPartChildren: () => null, shownParentOf: () => null };

/**
 * A local journal in shared coordinates: typing at one place as the insert it writes
 * (`typedInsertOf`), and any other journal projected (`projectJournalToShared`).
 */
export function projectTypingOrJournal(
  registry: DocumentRegistry,
  original: CanonicalPrimitiveJournal,
  tree?: ShownTree
): ProjectedJournal | ProjectionRefusal {
  const typed = typedInsertOf(registry, original);
  if (typed) return { ok: true, journal: { ...original, effects: [] }, plan: null, typed };
  return projectJournalToShared(registry, original, tree);
}

/**
 * Canonical journals address the visible tree. Concurrent split losers remain in Yjs for
 * undo, so their array entries must not shift a later edit onto a different run. Translate
 * against scratch trees in effect order. Validate before replaying either coordinate form:
 * scratch splices allocate too, so oversized input must reach the ordinary refusal path.
 */
export function projectJournalToShared(
  registry: DocumentRegistry,
  original: CanonicalPrimitiveJournal,
  tree: ShownTree = NOTHING_SHOWN
): ProjectedJournal | ProjectionRefusal {
  // Paragraph inline content is written to shared text; only the rest is projected here.
  const routed = routeInlineEffects(registry, original.effects, (id) => tree.shownParentOf(id));
  if (routed.refusal) return { ok: false, ...routed.refusal };
  const journal = routed.plan ? { ...original, effects: routed.passThrough } : original;
  const incoming = journal.effects.map(sharedEffect);
  const hidden = registry.replacementLoserRuns();
  const minted = incoming.filter((effect) => effect.kind === 'putNode').length;
  if (registry.nodeCount() + minted > registry.limits.maxNodes) {
    return { ok: false, code: 'too-many-nodes' };
  }
  // Bound incoming lists before collecting future moves. Do not flatten unvalidated
  // child arrays into an additional unbounded allocation.
  const reinserted = new Set<LogicalId>();
  // The parents this journal lists each child in, so releasing a child's other listings
  // never deletes the listing the same journal writes.
  const insertedInto = new Map<LogicalId, Set<LogicalId>>();
  const noteInsert = (id: LogicalId, parentId: LogicalId): void => {
    reinserted.add(id);
    const parents = insertedInto.get(id) ?? new Set<LogicalId>();
    parents.add(parentId);
    insertedInto.set(id, parents);
  };
  for (const effect of incoming) {
    if (effect.kind === 'spliceChildren') {
      if (effect.childLogicalIds.length > registry.limits.maxChildren)
        return { ok: false, code: 'too-many-children' };
      for (const id of effect.childLogicalIds) noteInsert(id, effect.parentLogicalId);
    } else if (effect.kind === 'moveNode') {
      noteInsert(effect.logicalId, effect.destinationParentLogicalId);
    }
    if (reinserted.size > registry.limits.maxNodes) return { ok: false, code: 'too-many-nodes' };
  }
  const raw = new JournalProjection(registry);
  const text = new TextCoordinates(registry, raw);
  const visible = new VisibleJournalProjection(
    registry,
    (parentId, children) => visibleIndexes(parentId, children),
    raw,
    text,
    (id) => mergedChildrenOf(id),
    (id) => tree.shownPartChildren(id)
  );
  const descriptors = new Map<LogicalId, SharedNodeDescriptor>();
  // The paraId of each thread entry this journal creates, as the materializer will read it.
  const entryKeys = new Map<LogicalId, string>();
  // The tree hides a peer's thread entry whose comment is gone. One this journal creates shows.
  const liveKeys = journalLiveKeys(() => tree.shownThreadEntries?.() ?? null, entryKeys);
  // The thread entries this journal creates resolved, which the rule prefers over a copy.
  const resolvedEntries = new Set<LogicalId>();
  const kindOf = (id: LogicalId): string | null => descriptors.get(id)?.kind ?? registry.kindOf(id);
  const shellOf = (id: LogicalId): ChildShell | null => {
    const descriptor = descriptors.get(id);
    if (!descriptor) return sharedChildShell(registry, id);
    if (descriptor.kind === 'textValue')
      return { kind: 'textValue', namespaceUri: '', localName: '' };
    const key = entryKeys.get(id);
    return {
      kind: descriptor.kind,
      namespaceUri: descriptor.qname.namespaceUri,
      localName: descriptor.qname.localName,
      ...(key === undefined ? {} : { key }),
      ...(resolvedEntries.has(id) ? { resolved: true } : {}),
    };
  };
  // Indexes of the children a replica shows under `parentId`, in the order it shows them.
  // This is the materializer's rule, so a local edit's visible indexes map back exactly:
  // no split losers, tombstones, repeats, or self-listing, and one copy of each singleton a
  // concurrent peer duplicated. A node this journal creates is live by definition.
  // `companions` maps a shown singleton's index to the hidden copies it stands for, and
  // `repeats` maps a shown child's index to its other listings in the same parent.
  // Children this journal listed right after a concurrent split sibling, by parent, with the
  // child each was listed after: each follows that one wherever the rule shows it, as the
  // shared order does once it holds the edit, though the stored ranks do not name it yet.
  const attached = new Map<LogicalId, Map<LogicalId, LogicalId>>();
  const ranksWith = (parentId: LogicalId, children: readonly LogicalId[]): SiblingRanks => {
    const ranks = registry.splitSiblings.ranksOf(parentId);
    const after = attached.get(parentId);
    if (!ranks || !after) return ranks;
    const out = new Map(ranks);
    let step = 0;
    for (const id of children) {
      const anchor = after.get(id);
      const rank = anchor === undefined || out.has(id) ? undefined : out.get(anchor);
      if (rank) out.set(id, { group: rank.group, rank: rank.rank + (step += 1) / 1e6 });
    }
    return out;
  };
  const visibleLayout = (
    parentId: LogicalId,
    children: readonly LogicalId[]
  ): {
    positions: number[];
    companions: ReadonlyMap<number, readonly number[]>;
    repeats: ReadonlyMap<number, readonly number[]>;
  } => {
    const seen = new Map<LogicalId, number>();
    const repeats = new Map<number, number[]>();
    const base: number[] = [];
    const winners =
      hidden.size === 0
        ? null
        : splitWinnerOrder(
            children,
            (id) => hidden.has(id),
            (id) => registry.splitLineageOf(id)
          );
    const shared = winners ?? children.map((_, index) => index);
    // Then the materializer's order of concurrent split siblings, over the same ids.
    const siblings = splitSiblingOrder(
      shared.map((index) => children[index]!),
      ranksWith(parentId, children)
    );
    (siblings ? siblings.map((at) => shared[at]!) : shared).forEach((index) => {
      const id = children[index]!;
      if (id === parentId || hidden.has(id)) return;
      const first = seen.get(id);
      if (first !== undefined) {
        // Two peers that move one block at the same time each list it at their own place.
        const others = repeats.get(first) ?? [];
        others.push(index);
        repeats.set(first, others);
        return;
      }
      // Two parents can list one child after concurrent moves, and the first one in document
      // order shows it. A listing here that lost to another parent shows nothing here, so it
      // takes no visible index. A child this journal lists is placed where the journal puts it.
      const placed = reinserted.has(id) ? parentId : registry.parentOf(id);
      if (
        placed !== null &&
        placed !== parentId &&
        registry.listingParents(id).includes(parentId)
      ) {
        return;
      }
      seen.set(id, index);
      // A tombstone is not shown, nor is a child whose record has not arrived yet, nor a split
      // text whose source has not: the materializer shows none of them. One record read, as
      // Enter in a long document reads this for every block.
      if (!descriptors.has(id) && !registry.showsAsChild(id)) return;
      base.push(index);
    });
    // A generic parent, such as a shape's properties, takes its rules from its element name.
    const parentKind = kindOf(parentId);
    const layout = singletonLayout(
      parentKind === 'generic' ? (shellOf(parentId) ?? parentKind) : parentKind,
      base.map((index) => children[index]!),
      shellOf,
      liveKeys(parentId)
    );
    if (!layout) return { positions: base, companions: new Map(), repeats };
    const companions = new Map<number, readonly number[]>();
    for (const [winner, losers] of layout.companions) {
      companions.set(
        base[winner]!,
        losers.map((at) => base[at]!)
      );
    }
    return { positions: layout.order.map((at) => base[at]!), companions, repeats };
  };
  const visibleIndexes = (parentId: LogicalId, children: readonly LogicalId[]): number[] =>
    visibleLayout(parentId, children).positions;
  const permuted = (positions: readonly number[]): boolean =>
    positions.some((index, at) => at > 0 && index < positions[at - 1]!);
  // The shared index at which `ids` land at visible index `visibleAt`. In shared order that is
  // before the child shown there. A conflict layout can move a leading `w:pPr` forward or the
  // paragraph mark's `w:rPr` back, and then no single rule fits both: try the slot before the
  // child shown at `visibleAt`, after the one shown before it, and the end, and keep the one
  // the same layout rule shows where the author put the children.
  const insertionIndex = (
    parentId: LogicalId,
    children: readonly LogicalId[],
    visibleAt: number,
    ids: readonly LogicalId[]
  ): number => {
    const positions = visibleIndexes(parentId, children);
    const before = positions[visibleAt] ?? children.length;
    // Beside concurrent split siblings shown in another order than listed, a child goes right
    // after the one shown before it: it then follows that sibling wherever the rule puts it.
    const ranks = ranksWith(parentId, children);
    const left = visibleAt > 0 ? positions[visibleAt - 1] : undefined;
    const shownAt = positions[visibleAt];
    if (
      ranks &&
      left !== undefined &&
      (ranks.has(children[left]!) || (shownAt !== undefined && ranks.has(children[shownAt]!)))
    ) {
      if (ranks.has(children[left]!)) {
        const after = attached.get(parentId) ?? new Map<LogicalId, LogicalId>();
        ids.forEach((id, at) => after.set(id, at === 0 ? children[left]! : ids[at - 1]!));
        attached.set(parentId, after);
      }
      return left + 1;
    }
    if (!permuted(positions)) return before;
    const after = visibleAt > 0 ? positions[visibleAt - 1]! + 1 : 0;
    for (const at of [before, after, children.length]) {
      const next = [...children.slice(0, at), ...ids, ...children.slice(at)];
      const shown = visibleIndexes(parentId, next).map((index) => next[index]);
      if (ids.every((id, offset) => shown[visibleAt + offset] === id)) return at;
    }
    return before;
  };
  // A node can be listed by two parents after concurrent moves, and the one this replica
  // shows it under won the placement. Deleting that parent deletes what the author saw in
  // it, so every other listing of those descendants goes too. Left listed elsewhere, the
  // deleted content came back under the other parent on every replica.
  const releaseElsewhere = (root: LogicalId): void => {
    const stack = [root];
    const seen = new Set<LogicalId>();
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (seen.has(node)) continue;
      seen.add(node);
      const shape = raw.node(node);
      if (!shape || shape.isText) continue;
      for (const child of shape.children) {
        if (reinserted.has(child) || registry.parentOf(child) !== node) continue;
        for (const lister of registry.listingParents(child)) {
          if (lister === node) continue;
          const other = raw.node(lister);
          const at = other && !other.isText ? other.children.indexOf(child) : -1;
          if (at < 0) continue;
          emit({
            kind: 'spliceChildren',
            parentLogicalId: lister,
            start: at,
            deleteCount: 1,
            childLogicalIds: [],
          });
        }
        stack.push(child);
      }
    }
  };
  // A child removed from the parent that shows it can still be listed by a parent that lost
  // its placement. Left there, that listing showed the child again: a deleted block came
  // back, or a block moved in its parent showed inside the other one. So removing a child
  // from where it shows removes its other listings too, except those this journal writes.
  const releaseOtherListings = (id: LogicalId, parentId: LogicalId): void => {
    if (registry.parentOf(id) !== parentId) return;
    for (const lister of registry.listingParents(id)) {
      if (lister === parentId || insertedInto.get(id)?.has(lister)) continue;
      const other = raw.node(lister);
      if (!other || other.isText) continue;
      for (let at = other.children.length - 1; at >= 0; at -= 1) {
        if (other.children[at] !== id) continue;
        emit({
          kind: 'spliceChildren',
          parentLogicalId: lister,
          start: at,
          deleteCount: 1,
          childLogicalIds: [],
        });
      }
    }
  };
  // An adopted child is shown under the join survivor but listed under the tombstone it
  // came from. Before a journal addresses the survivor's children, list the adopted ones
  // where they are shown, so shared state holds the order the local edit was made against.
  // A part root can show members no parent lists, which the view adopted, in an order of its
  // own. The editor counts them, so before a journal addresses that root, its listing becomes
  // what it shows, and the journal's indexes land where its author saw them.
  const listedAsShown = new Set<LogicalId>();
  const listPartMembersAsShown = (parentId: LogicalId): void => {
    if (listedAsShown.has(parentId)) return;
    listedAsShown.add(parentId);
    const shown = tree.shownPartChildren(parentId);
    const parent = raw.node(parentId);
    if (!shown || !parent || parent.isText) return;
    // Repeats it hides are listed after what it shows, so the singleton rule hides them
    // again and deleting the member they repeat deletes them with it.
    const repeats = tree.hiddenPartChildren?.(parentId) ?? [];
    const listed = parent.children;
    // A thread entry the tree hides for a deleted comment stays where it is listed.
    const keys = liveKeys(parentId);
    const plain = keys ? listed.filter((id) => !orphanThreadEntry(id, shellOf(id), keys)) : listed;
    if (
      repeats.length === 0 &&
      shown.length === plain.length &&
      shown.every((id, at) => plain[at] === id)
    ) {
      return;
    }
    const order = [...shown, ...repeats];
    for (const id of order) {
      if (listed.includes(id)) continue;
      for (const lister of registry.listingParents(id)) {
        const source = raw.node(lister);
        const at = source && !source.isText ? source.children.indexOf(id) : -1;
        if (at < 0 || lister === parentId) continue;
        emit({
          kind: 'spliceChildren',
          parentLogicalId: lister,
          start: at,
          deleteCount: 1,
          childLogicalIds: [],
        });
      }
    }
    const kept = listed.filter((id) => !order.includes(id));
    emit({
      kind: 'spliceChildren',
      parentLogicalId: parentId,
      start: 0,
      deleteCount: listed.length,
      childLogicalIds: [...order, ...kept],
    });
  };
  // A proposal of a concurrent split shows on another paragraph mark than the one that lists
  // it (`split-mark-moves.ts`). Before a journal addresses either, or an element inside the
  // proposal, list it where it shows, with the stale copies it replaces leaving.
  const marksWhereShown = new Set<LogicalId>();
  const listMarksWhereShown = (parentId: LogicalId): void => {
    const pending = [parentId];
    // A mark element sits at most three levels below its paragraph (`w:pPr/w:rPr/w:ins`).
    for (let id = registry.parentOf(parentId), up = 0; id && up < 3; up += 1) {
      pending.push(id);
      id = registry.parentOf(id);
    }
    for (let at = pending.pop(); at !== undefined; at = pending.pop()) listMarkMovesAt(at, pending);
  };
  const listMarkMovesAt = (parentId: LogicalId, pending: LogicalId[]): void => {
    for (const move of splitMarkMoves(registry).movesAt(parentId)) {
      if (marksWhereShown.has(move.node)) continue;
      marksWhereShown.add(move.node);
      const from = raw.node(move.from);
      const shownIn = move.to === null ? null : raw.node(move.to);
      const to = shownIn && !shownIn.isText ? shownIn : null;
      if (!from || from.isText || (move.to !== null && !to)) continue;
      const at = from.children.indexOf(move.node);
      if (at < 0 || to?.children.includes(move.node)) continue;
      emit({
        kind: 'spliceChildren',
        parentLogicalId: move.from,
        start: at,
        deleteCount: 1,
        childLogicalIds: [],
      });
      // A stale copy of an earlier proposal shows nowhere, so it only leaves.
      if (move.to === null || !to) continue;
      emit({
        kind: 'spliceChildren',
        parentLogicalId: move.to,
        start: move.first ? 0 : markPropertiesEnd(registry, to.children),
        deleteCount: 0,
        childLogicalIds: [move.node],
      });
      pending.push(move.to);
    }
  };
  const listedWhereShown = new Set<LogicalId>();
  const listAdoptedWhereShown = (parentId: LogicalId): void => {
    if (listedWhereShown.has(parentId)) return;
    listedWhereShown.add(parentId);
    const parent = raw.node(parentId);
    if (!parent || parent.isText) return;
    // Hidden split losers move too. A losing copy listed before its winner is the slot the
    // winner shows in, so leaving it behind under the tombstone flipped the shown order of
    // the winner and the children between them as soon as the author edited the survivor.
    const adopted = registry
      .adoptedChildren(parentId)
      .filter((id) => !parent.children.includes(id));
    if (adopted.length === 0) return;
    for (const id of adopted) {
      for (const lister of registry.listingParents(id)) {
        if (registry.replacedByOf(lister) !== parentId) continue;
        const source = raw.node(lister);
        const at = source && !source.isText ? source.children.indexOf(id) : -1;
        if (at < 0) continue;
        emit({
          kind: 'spliceChildren',
          parentLogicalId: lister,
          start: at,
          deleteCount: 1,
          childLogicalIds: [],
        });
      }
    }
    // They show after the survivor's own children, so they go in after the last one shown,
    // which beside reordered split siblings is not the last one listed.
    const shownCount = visibleIndexes(parentId, parent.children).length;
    emit({
      kind: 'spliceChildren',
      parentLogicalId: parentId,
      start: insertionIndex(parentId, parent.children, shownCount, adopted),
      deleteCount: 0,
      childLogicalIds: adopted,
    });
  };
  // The children a winning property container shows from its hidden copies, in shared state.
  const mergedCopiesOf = (containerId: LogicalId): LogicalId[] => {
    if (!MERGED_KINDS.has(kindOf(containerId) ?? '')) return [];
    const parentId = registry.parentOf(containerId);
    const parent = parentId ? raw.node(parentId) : null;
    if (!parentId || !parent || parent.isText) return [];
    const copies = visibleLayout(parentId, parent.children).companions.get(
      parent.children.indexOf(containerId)
    );
    // A copy that shows on another paragraph mark (`split-mark-moves.ts`) merges nowhere here.
    const moves = splitMarkMoves(registry);
    return (copies ?? [])
      .map((index) => parent.children[index]!)
      .filter((id) => !moves.movedOut(parentId, id));
  };
  const mergedChildrenOf = (containerId: LogicalId): LogicalId[] => {
    const out: LogicalId[] = [];
    for (const copyId of mergedCopiesOf(containerId)) {
      const copy = raw.node(copyId);
      if (copy && !copy.isText) out.push(...copy.children);
    }
    return out;
  };
  // A winning property container also shows the children of the copies a concurrent peer
  // wrote (`partitionWithMerges`). Before a journal addresses its children, list those where
  // they are shown, after its own, so the edit lands on the property its author saw.
  const mergedWhereShown = new Set<LogicalId>();
  const listMergedWhereShown = (containerId: LogicalId): void => {
    if (mergedWhereShown.has(containerId)) return;
    mergedWhereShown.add(containerId);
    const container = raw.node(containerId);
    if (!container || container.isText) return;
    const moved: LogicalId[] = [];
    for (const copyId of mergedCopiesOf(containerId)) {
      const copy = raw.node(copyId);
      if (!copy || copy.isText || copy.children.length === 0) continue;
      const children = [...copy.children];
      emit({
        kind: 'spliceChildren',
        parentLogicalId: copyId,
        start: 0,
        deleteCount: children.length,
        childLogicalIds: [],
      });
      for (const id of children) {
        if (!container.children.includes(id) && !moved.includes(id)) moved.push(id);
      }
    }
    if (moved.length === 0) return;
    emit({
      kind: 'spliceChildren',
      parentLogicalId: containerId,
      start: raw.node(containerId)!.children.length,
      deleteCount: 0,
      childLogicalIds: moved,
    });
  };
  const recording: SplitTextRecordingRegistry = {
    limits: registry.limits,
    projectedTextValue: (id) => (raw.node(id)?.isText ? text.value(id) : null),
    registerSplitText: (product, source, start, end) => text.register(product, source, start, end),
    splitTextPending: (id) => registry.splitTextPending(id),
    record: (id): SharedRecord | null => {
      const shape = raw.node(id);
      if (!shape) return null;
      if (shape.isText) return { logicalId: id, kind: 'textValue', value: text.value(id) };
      const descriptor = descriptors.get(id);
      const original = descriptor ? null : registry.record(id);
      if (original && original.kind !== 'textValue')
        return { ...original, childIds: shape.children };
      if (!descriptor || descriptor.kind === 'textValue') return null;
      return {
        logicalId: id,
        kind: descriptor.kind,
        namespaceUri: descriptor.qname.namespaceUri,
        localName: descriptor.qname.localName,
        prefix: descriptor.qname.prefix ?? '',
        attributes: [],
        bindings: [],
        childIds: shape.children,
      };
    },
  };
  const effects: SharedEffect[] = [];
  let refusal: ProjectionRefusal | null = null;
  const emit = (effect: SharedEffect): void => {
    if (refusal) return;
    const result = validateEffect(registry, effect, raw);
    if (result && !result.ok) {
      refusal = result;
      return;
    }
    effects.push(effect);
    projectEffect(raw, effect);
    if (effect.kind === 'spliceText') text.apply(effect);
  };
  try {
    // Proposals go where they show first, before the edit, as writes of their own: they
    // change nothing anyone sees, so an undo of the edit leaves them where they show.
    for (const effect of incoming) {
      if (effect.kind === 'spliceChildren') listMarksWhereShown(effect.parentLogicalId);
      else if (effect.kind === 'moveNode') listMarksWhereShown(effect.destinationParentLogicalId);
    }
    if (refusal) return refusal;
    const listed = effects.length;
    for (const effect of incoming) {
      const result = validateEffect(registry, effect, visible);
      if (result && !result.ok) return result;
      projectEffect(visible, effect);
      if (effect.kind === 'putNode')
        descriptors.set(effect.descriptor.logicalId, effect.descriptor);
      if (effect.kind === 'setAttribute' && isW15Attribute(effect.qname, 'paraId')) {
        const shell = shellOf(effect.logicalId);
        if (shell && descriptors.has(effect.logicalId) && isThreadEntry(shell)) {
          if (effect.value === null) entryKeys.delete(effect.logicalId);
          else entryKeys.set(effect.logicalId, threadEntryKey(effect.value));
        }
      }
      const writesDone = effect.kind === 'setAttribute' && isW15Attribute(effect.qname, 'done');
      if (writesDone && descriptors.has(effect.logicalId)) {
        if (effect.value !== null && threadEntryResolved(effect.value)) {
          resolvedEntries.add(effect.logicalId);
        } else resolvedEntries.delete(effect.logicalId);
      }
      if (effect.kind === 'spliceText') {
        const range = text.range(effect.logicalId);
        emit(
          range
            ? withProjectedTarget(
                {
                  ...effect,
                  logicalId: range.sourceId,
                  utf16Start: range.start + effect.utf16Start,
                },
                { logicalId: effect.logicalId, utf16Start: effect.utf16Start }
              )
            : effect
        );
      } else if (effect.kind === 'spliceChildren') {
        listPartMembersAsShown(effect.parentLogicalId);
        listMarksWhereShown(effect.parentLogicalId);
        listAdoptedWhereShown(effect.parentLogicalId);
        listMergedWhereShown(effect.parentLogicalId);
        const parent = raw.node(effect.parentLogicalId);
        if (!parent || parent.isText) return { ok: false, code: 'invalid-bound' };
        const { positions, companions, repeats } = visibleLayout(
          effect.parentLogicalId,
          parent.children
        );
        const removed = positions
          .slice(effect.start, effect.start + effect.deleteCount)
          .map((index) => parent.children[index]!);
        if (effect.deleteCount === 0) {
          const ids = effect.childLogicalIds;
          emit({
            ...effect,
            start: insertionIndex(effect.parentLogicalId, parent.children, effect.start, ids),
          });
        } else {
          // Delete only visible entries. Hidden entries between them belong to another branch;
          // deleting the entire raw interval would alter that branch's undo history.
          const selected = positions.slice(effect.start, effect.start + effect.deleteCount);
          // Deleting a shown singleton deletes the copies it hid as well, or the next copy
          // would show the value this author just removed. Deleting a shown child deletes
          // its other listings in this parent too: a block that two peers moved at once is
          // listed twice, and moving it again left the other listing to show it where it was.
          const hiddenCopies = selected.flatMap((index) => [
            ...(companions.get(index) ?? []),
            ...(repeats.get(index) ?? []),
          ]);
          if (hiddenCopies.length > 0 || permuted(positions)) {
            // A conflict hid copies, or moved a properties element out of shared order.
            // Delete from the highest index down, then insert where the range began.
            const doomed = [...selected, ...hiddenCopies].sort((left, right) => right - left);
            for (const index of doomed) {
              emit({ ...effect, start: index, deleteCount: 1, childLogicalIds: [] });
            }
            const after = raw.node(effect.parentLogicalId);
            if (effect.childLogicalIds.length > 0 && after && !after.isText) {
              const ids = effect.childLogicalIds;
              const at = insertionIndex(effect.parentLogicalId, after.children, effect.start, ids);
              emit({ ...effect, start: at, deleteCount: 0 });
            }
            selected.length = 0;
          }
          let end = selected.length;
          while (end > 0) {
            let first = end - 1;
            while (first > 0 && selected[first - 1] === selected[first]! - 1) first -= 1;
            emit({
              ...effect,
              start: selected[first]!,
              deleteCount: end - first,
              childLogicalIds: first === 0 ? effect.childLogicalIds : [],
            });
            end = first;
          }
        }
        // A deleted block takes what it showed with it, as a Yjs node takes its nested content.
        if (!refusal) {
          for (const id of removed) {
            releaseOtherListings(id, effect.parentLogicalId);
            if (!reinserted.has(id)) releaseElsewhere(id);
          }
        }
        if (!refusal && effect.childLogicalIds.length > 0) {
          for (const id of removed) {
            if (reinserted.has(id) && !descriptors.has(id)) continue;
            const products = splitProductsOf(kindOf(id), effect.childLogicalIds, kindOf);
            if (products) recordSplitTextSources(recording, id, products);
          }
        }
      } else if (effect.kind === 'moveNode') {
        // moveNode's destination index is measured AFTER unlinking the source.
        listPartMembersAsShown(effect.destinationParentLogicalId);
        listMarksWhereShown(effect.destinationParentLogicalId);
        listAdoptedWhereShown(effect.destinationParentLogicalId);
        listMergedWhereShown(effect.destinationParentLogicalId);
        const parent = raw.node(effect.destinationParentLogicalId);
        if (!parent || parent.isText) return { ok: false, code: 'invalid-bound' };
        const children = parent.children.filter((id) => id !== effect.logicalId);
        emit({
          ...effect,
          destinationIndex: insertionIndex(
            effect.destinationParentLogicalId,
            children,
            effect.destinationIndex,
            [effect.logicalId]
          ),
        });
      } else if (writesDone && !descriptors.has(effect.logicalId)) {
        const copies = threadEntryCopiesOf(registry, raw, tree, effect.logicalId);
        emit(effect);
        for (const copy of copies) emit({ ...effect, logicalId: copy });
      } else {
        emit(effect);
      }
      if (refusal) return refusal;
    }
    releaseOrphanEntries(registry, raw, incoming, tree.shownThreadEntries?.() ?? null, emit);
    if (refusal) return refusal;
    return { ok: true, journal: { effects }, plan: routed.plan, listed };
  } finally {
    text.destroy();
  }
}
