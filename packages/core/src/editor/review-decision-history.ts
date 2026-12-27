// Which tracked changes a local commit accepted or rejected, and which of them an undo or a
// redo moves back. Feeds the `reviewChangesDecided` event.
//
// The resolver records effects in this commit's private buffer. The editor adds
// intent and presentation only after the entire package transaction succeeds.
//
// A decision is remembered under the undo entry that holds it, in the same way as the selection
// (`document-selection-history.ts`). Undo and redo therefore find it whatever else the entry
// holds, and forget it when the entry leaves the history.

import type { DecidedReviewChange, ReviewChangesDecidedEvent } from '../contracts/editor-events.ts';
import { randomSessionId } from '../automation/diagnostics.ts';
import {
  revisionDecisionsIn,
  type RevisionDecisionNote,
} from '../automation/revision-decision-notes.ts';
import type { TreeDocxSessionView } from '../binding/tree-session.ts';
import {
  captureResolutions,
  type ResolutionOptions,
  type RevisionEffect,
} from '../store/store/revision-resolution-effects.ts';
import { deepFreezeValue } from './docx-editor-support.ts';
import type { EditorCollaborationSession } from '../collaboration/index.ts';
import {
  reviewItemKey,
  revisionSiteNodeIdsOf,
  type ReviewItem,
  type ReviewRevisionItem,
} from '../store/store/review-items.ts';
import { collectRevisionSites } from '../store/store/tree-op-revisions.ts';
import type { TreeDocOp } from '../store/store/tree-ops.ts';
import { undoHistoryPosition } from '../store/store/undo-history-position.ts';
import { narrowReviewItems, replacementPairHalves } from './review-replacement-pairs.ts';

/** How the surface reports decisions. `listening` is asked first, so an unheard one is free. */
export interface ReviewDecisionHook {
  listening(): boolean;
  emit(event: ReviewChangesDecidedEvent): void;
}

export type ReviewDecisionSession = Pick<TreeDocxSessionView, 'reviewItems' | 'currentPackage'>;

type Anchor = NonNullable<
  ReturnType<NonNullable<EditorCollaborationSession['anchorRetainedRange']>>
>;
interface RecordedChange {
  readonly change: DecidedReviewChange;
  readonly sites: readonly string[];
  readonly anchors: readonly Anchor[];
  readonly restored: Set<string>;
  /** Sites that hold this change together with others, after an undo merged their wrappers. */
  readonly joined: Set<string>;
  readonly halves?: readonly RecordedChange[];
}
interface RecordedDecision {
  readonly decisionId: string;
  readonly changes: readonly RecordedChange[];
}

export class ReviewDecisionHistory {
  private readonly position;
  private readonly anchor?: EditorCollaborationSession['anchorRetainedRange'];
  private readonly entries = new WeakMap<object, readonly RecordedDecision[]>();
  private pending: RecordedDecision | null = null;
  private prefix: string | null = null;
  private count = 0;

  constructor(
    owner: object | undefined,
    private readonly session: ReviewDecisionSession,
    private readonly hook: ReviewDecisionHook | undefined
  ) {
    this.anchor = (owner as EditorCollaborationSession | undefined)?.anchorRetainedRange?.bind(
      owner
    );
    this.position = owner ? undoHistoryPosition(owner) : undefined;
  }

  /** Run a write that `notes` may describe as a decision, and keep what it decided. */
  watch<T extends { committed: boolean }>(
    notes: readonly RevisionDecisionNote[] | undefined,
    run: (capture?: ResolutionOptions) => T
  ): T {
    if (!notes || !this.hook?.listening()) return run();
    const items = narrowReviewItems(this.session.reviewItems(), undefined);
    const output: RevisionEffect[][] = [];
    const identities = new Map<string, string>();
    const anchors = new Map<ReviewRevisionItem, Anchor[]>();
    for (const item of items) {
      if (item.kind !== 'revision') continue;
      for (const id of revisionSiteNodeIdsOf(item)) identities.set(id, this.identity(id));
      if (!this.anchor) continue;
      const halves = replacementPairHalves(item);
      for (const change of halves ? [halves.deletion, halves.insertion] : [item]) {
        if (change.revisionKind !== 'insert' && change.revisionKind !== 'delete') continue;
        const retained: Anchor[] = [];
        for (const { start, end } of change.ranges) {
          if (start.offset === end.offset && start.paragraphId === end.paragraphId) continue;
          const anchor = this.anchor({
            anchor: { nodeId: start.paragraphId, offset: start.offset },
            head: { nodeId: end.paragraphId, offset: end.offset },
          });
          if (anchor) retained.push(anchor);
        }
        anchors.set(change, retained);
      }
    }
    const result = run(captureResolutions(output));
    if (!result.committed) return result;
    const changes = decidedChanges(items, output, notes, identities, anchors);
    if (changes.length > 0) this.pending = { decisionId: this.nextId(), changes };
    return result;
  }

  watchOps<T extends { committed: boolean }>(
    ops: readonly TreeDocOp[],
    run: (capture?: ResolutionOptions) => T
  ): T {
    return this.watch(revisionDecisionsIn(ops), run);
  }

  /** Open a commit. The returned function closes it: it files the decision and reports it. */
  begin(): () => void {
    this.pending = null;
    const previous = this.position?.current() ?? null;
    return () => {
      const decision = this.pending;
      this.pending = null;
      const key = this.position?.current();
      if (key) {
        // An edit that extends a history group can replace the entry the group started.
        const replaced = previous && previous !== key && this.position?.merged?.(previous);
        const earlier =
          this.entries.get(key) ?? (replaced ? this.entries.get(previous) : undefined) ?? [];
        const all = decision ? [...earlier, decision] : earlier;
        if (all.length > 0) this.entries.set(key, all);
      }
      if (decision)
        this.hook?.emit({
          decisionId: decision.decisionId,
          phase: 'decided',
          changes: decision.changes.map(({ change }) => change),
        });
    };
  }

  /** Run one undo or redo, and report the decisions of the entry it moved. */
  step<T extends { readonly changed: boolean }>(direction: 'undo' | 'redo', run: () => T): T {
    if (!this.hook?.listening()) return run();
    const position = this.position;
    const top = position?.current();
    const before = new Map(this.session.currentPackage().parts);
    position?.takeStepped?.();
    const result = run();
    if (!result.changed) return result;
    const key = position?.takeStepped
      ? position.takeStepped()
      : direction === 'undo'
        ? top
        : position?.current();
    const decisions = key ? this.entries.get(key) : undefined;
    if (!decisions) return result;
    const undone = direction === 'undo';
    const after = this.session.currentPackage().parts;
    const [present, absent] = undone ? [after, before] : [before, after];
    // Only read parts touched by this history step. The review queue can
    // still be cached while a mixed automation edit is being published.
    const moved = new Set<string>();
    for (const [name, part] of present) {
      const other = absent.get(name);
      if (part === other) continue;
      for (const site of collectRevisionSites(part)) moved.add(this.identity(site.node.id));
      if (other)
        for (const site of collectRevisionSites(other)) moved.delete(this.identity(site.node.id));
    }
    const returned: ReadonlySet<string> = new Set(moved);
    // Reserve exact matches before consulting character lineage. A peer
    // can split a wrapper, leaving a new site around the original characters.
    const reserved = new Set(decisions.flatMap((d) => d.changes.flatMap((c) => c.sites)));
    const descendants = (record: RecordedChange) => {
      const ids = new Set<string>();
      for (const resolve of record.anchors) {
        const range = resolve();
        if (!range) continue;
        const matches = this.session
          .reviewItems()
          .filter(
            (item): item is ReviewRevisionItem =>
              item.kind === 'revision' &&
              item.revisionKind === record.change.item.revisionKind &&
              item.ranges.some(
                ({ start, end }) =>
                  start.paragraphId === range.anchor.nodeId &&
                  start.offset === range.anchor.offset &&
                  end.paragraphId === range.head.nodeId &&
                  end.offset === range.head.offset
              )
          );
        if (matches.length !== 1) continue;
        for (const id of revisionSiteNodeIdsOf(matches[0]!)) {
          const key = this.identity(id);
          if (!reserved.has(key) && moved.has(key)) ids.add(key);
        }
      }
      return ids;
    };
    // A peer can delete the text between two pieces with one address. Undo then restores both
    // in one wrapper, which only one record finds by its site.
    const holders = (record: RecordedChange) => {
      const { revisionKind, author, date } = record.change.item;
      const ids = new Set<string>();
      for (const resolve of record.anchors) {
        const range = resolve();
        if (!range || range.anchor.nodeId !== range.head.nodeId) continue;
        const { nodeId, offset: from } = range.anchor;
        const to = range.head.offset;
        if (from >= to) continue;
        for (const item of this.session.reviewItems()) {
          if (item.kind !== 'revision' || item.revisionKind !== revisionKind) continue;
          if (item.author !== author || item.date !== date) continue;
          const holds = item.ranges.some(
            ({ start, end }) =>
              start.paragraphId === nodeId &&
              end.paragraphId === nodeId &&
              start.offset <= from &&
              end.offset >= to
          );
          if (!holds) continue;
          for (const site of revisionSiteNodeIdsOf(item)) {
            const key = this.identity(site);
            if (returned.has(key)) ids.add(key);
          }
        }
      }
      return ids;
    };
    const matching = (record: RecordedChange): DecidedReviewChange[] => {
      if (record.halves) {
        const parts = record.halves.flatMap(matching);
        return parts.length === 2 ? [record.change] : parts;
      }
      let found = false;
      if (undone) {
        record.restored.clear();
        record.joined.clear();
      }
      for (const id of record.sites) if (moved.delete(id)) found = true;
      if (!found && undone && moved.size)
        for (const id of descendants(record)) record.restored.add(id);
      for (const id of record.restored) if (moved.delete(id)) found = true;
      if (!found && undone && returned.size)
        for (const id of holders(record)) record.joined.add(id);
      // Another record can have claimed the shared site already.
      for (const id of record.joined) if (returned.has(id)) found = true;
      return found ? [record.change] : [];
    };
    for (const { decisionId, changes } of undone ? [...decisions].reverse() : decisions)
      this.hook.emit({
        decisionId,
        phase: undone ? 'undone' : 'redone',
        changes: changes.flatMap(matching),
      });
    return result;
  }

  private identity(id: string) {
    return this.position?.revisionIdentity?.(id) ?? id;
  }

  /** Unique across editors, so the participants of a session can write to one log. */
  private nextId(): string {
    this.prefix ??= randomSessionId();
    return `${this.prefix}-${(this.count += 1)}`;
  }
}

function decidedChanges(
  items: readonly ReviewItem[],
  output: RevisionEffect[][],
  notes: readonly RevisionDecisionNote[],
  identities: ReadonlyMap<string, string>,
  anchors: ReadonlyMap<ReviewRevisionItem, Anchor[]>
): RecordedChange[] {
  const bySite = new Map<string, RevisionEffect>();
  for (const effects of output) for (const effect of effects) bySite.set(effect.siteId, effect);
  const all = notes.includes('all');
  const named = new Set(notes.flatMap((note) => (note === 'all' ? [] : note)));
  function record(item: ReviewRevisionItem, pairKey?: string): RecordedChange | undefined {
    const ids = revisionSiteNodeIdsOf(item);
    if (!ids.length || !ids.every((id) => bySite.has(id))) return;
    const key = reviewItemKey(item);
    const resolved = ids.map((id) => bySite.get(id)!);
    const requested =
      all ||
      named.has(key) ||
      (notes.length === 0 && resolved.some((effect) => effect.cause === 'resolved'));
    const outcome = resolved.some((effect) => effect.action === 'accept') ? 'accepted' : 'rejected';
    return {
      change: {
        key,
        ...(pairKey ? { pairKey } : {}),
        item: deepFreezeValue(structuredClone(item)),
        requested,
        outcome,
      },
      sites: ids.map((id) => identities.get(id)!),
      anchors: anchors.get(item) ?? [],
      restored: new Set(),
      joined: new Set(),
    };
  }
  const changes: RecordedChange[] = [];
  for (const item of items) {
    if (item.kind !== 'revision') continue;
    const halves = replacementPairHalves(item);
    if (!halves) {
      const change = record(item);
      if (change) changes.push(change);
      continue;
    }
    const key = reviewItemKey(item);
    const deletion = record(halves.deletion, key);
    const insertion = record(halves.insertion, key);
    if (
      deletion &&
      insertion &&
      deletion.change.outcome === insertion.change.outcome &&
      deletion.change.requested === insertion.change.requested
    ) {
      const pair = record(item, key)!;
      changes.push({
        ...pair,
        change: { ...pair.change, requested: deletion.change.requested },
        halves: [deletion, insertion],
      });
    } else {
      if (deletion) changes.push(deletion);
      if (insertion) changes.push(insertion);
    }
  }
  return changes;
}
