// Which tracked changes a local commit accepted or rejected, and which of them an undo or a
// redo moves back. Feeds the `reviewChangesDecided` event.
//
// The answer is read from the document, not from the request: a change counts as decided when
// none of its revision elements is left after the commit. So a refused decision, a change that
// a lock keeps, and a change that only lost a piece report nothing.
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
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import {
  reviewItemKey,
  revisionSiteNodeIdsOf,
  type ReviewItem,
  type ReviewRevisionItem,
} from '../store/store/review-items.ts';
import { acceptedRowInsertions } from '../store/store/revision-moved-row-decision.ts';
import { collectRevisionSites, type RevisionSite } from '../store/store/tree-op-revisions.ts';
import type { TreeDocOp } from '../store/store/tree-ops.ts';
import { undoHistoryPosition } from '../store/store/undo-history-position.ts';
import { narrowReviewItems, replacementPairHalves } from './review-replacement-pairs.ts';

/** How the surface reports decisions. `listening` is asked first, so an unheard one is free. */
export interface ReviewDecisionHook {
  listening(): boolean;
  emit(event: ReviewChangesDecidedEvent): void;
}

export type ReviewDecisionSession = Pick<TreeDocxSessionView, 'reviewItems' | 'currentPackage'>;

type Parts = ReadonlyMap<string, OoxmlPart>;

interface RecordedChange {
  readonly change: DecidedReviewChange;
  /** Its revision elements by element name and Word address: ids of nodes do not outlive a peer's edit. */
  readonly marks: readonly string[];
}
interface RecordedDecision {
  readonly decisionId: string;
  readonly changes: readonly RecordedChange[];
}

export class ReviewDecisionHistory {
  private readonly position;
  private readonly entries = new WeakMap<object, readonly RecordedDecision[]>();
  private pending: RecordedDecision | null = null;
  private prefix: string | null = null;
  private count = 0;

  constructor(
    owner: object | undefined,
    private readonly session: ReviewDecisionSession,
    private readonly hook: ReviewDecisionHook | undefined
  ) {
    this.position = owner ? undoHistoryPosition(owner) : undefined;
  }

  /** Run a write that `notes` may describe as a decision, and keep what it decided. */
  watch<T>(notes: readonly RevisionDecisionNote[] | undefined, run: () => T): T {
    if (!notes || !this.hook?.listening()) return run();
    const items = this.session.reviewItems();
    const before = new Map(this.parts());
    const result = run();
    const changes = decidedChanges(items, before, this.parts(), notes);
    if (changes.length > 0) this.pending = { decisionId: this.nextId(), changes };
    return result;
  }

  /** `watch` for a batch of editing API ops, which carry their own notes. */
  watchOps<T>(ops: readonly TreeDocOp[], run: () => T): T {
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
    const before = new Map(this.parts());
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
    const after = this.parts();
    const moved = undone ? addedMarks(before, after) : addedMarks(after, before);
    for (const { decisionId, changes } of undone ? [...decisions].reverse() : decisions)
      this.hook.emit({
        decisionId,
        phase: undone ? 'undone' : 'redone',
        changes: changes.filter(({ marks }) => take(moved, marks)).map(({ change }) => change),
      });
    return result;
  }

  private parts(): Parts {
    return this.session.currentPackage().parts;
  }

  /** Unique across editors, so the participants of a session can write to one log. */
  private nextId(): string {
    this.prefix ??= randomSessionId();
    return `${this.prefix}-${(this.count += 1)}`;
  }
}

/** The revision elements of the parts that differ, by node id. */
function markedSites(parts: Parts, other: Parts): Map<string, string> {
  const marks = new Map<string, string>();
  for (const [name, part] of parts) {
    if (other.get(name) === part) continue;
    for (const site of collectRevisionSites(part)) marks.set(site.node.id, markOf(name, site));
  }
  return marks;
}

function markOf(part: string, { node }: RevisionSite): string {
  const value = (name: string) =>
    node.attributes.find((attribute) => attribute.localName === name)?.value ?? '';
  return JSON.stringify([part, node.localName, value('id'), value('author'), value('date')]);
}

function counted(marks: Iterable<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const mark of marks) counts.set(mark, (counts.get(mark) ?? 0) + 1);
  return counts;
}

/** How many more elements of each mark `to` holds than `from`. */
function addedMarks(from: Parts, to: Parts): Map<string, number> {
  const added = counted(markedSites(to, from).values());
  for (const [mark, count] of counted(markedSites(from, to).values()))
    if (added.has(mark)) added.set(mark, added.get(mark)! - count);
  return added;
}

/** Take the marks of one change out of `available`. False when none of them is there. */
function take(available: Map<string, number>, marks: readonly string[]): boolean {
  let found = false;
  for (const mark of marks) {
    const left = available.get(mark) ?? 0;
    if (left <= 0) continue;
    available.set(mark, left - 1);
    found = true;
  }
  return found;
}

function decidedChanges(
  items: readonly ReviewItem[],
  before: Parts,
  after: Parts,
  notes: readonly RevisionDecisionNote[]
): readonly RecordedChange[] {
  const decisionFor = indexDecisions(notes);
  const old = markedSites(before, after);
  const current = markedSites(after, before);
  // A decision can rewrite a change it leaves pending, such as when it splits its wrapper.
  const rewritten = new Set<string>();
  for (const [id, mark] of current) if (!old.has(id)) rewritten.add(mark);
  const marksOf = (item: ReviewRevisionItem): readonly string[] =>
    revisionSiteNodeIdsOf(item).flatMap((id) => old.get(id) ?? []);
  const gone = (item: ReviewRevisionItem): boolean => {
    const marks = marksOf(item);
    return (
      marks.length > 0 &&
      !revisionSiteNodeIdsOf(item).some((id) => current.has(id)) &&
      !marks.some((mark) => rewritten.has(mark))
    );
  };
  const record = (
    item: ReviewRevisionItem,
    decided: Decided,
    pairKey?: string
  ): RecordedChange => ({
    change: {
      key: reviewItemKey(item),
      ...(pairKey === undefined ? {} : { pairKey }),
      item,
      ...decided,
    },
    marks: marksOf(item),
  });
  const changes: RecordedChange[] = [];
  // Read as `getReviewItems()` lists them by default: a replacement is one change.
  for (const item of narrowReviewItems(items, undefined)) {
    if (item.kind !== 'revision') continue;
    const halves = replacementPairHalves(item);
    if (!halves) {
      if (gone(item)) changes.push(record(item, decisionFor(item)));
      continue;
    }
    const pairKey = reviewItemKey(item);
    const decided = [halves.deletion, halves.insertion].filter(gone).map((half) => ({
      half,
      decision: decisionFor(half),
    }));
    const [first, second] = decided;
    if (
      first &&
      second &&
      first.decision.outcome === second.decision.outcome &&
      first.decision.requested === second.decision.requested
    )
      changes.push(record(item, first.decision, pairKey));
    else for (const { half, decision } of decided) changes.push(record(half, decision, pairKey));
  }
  return changes;
}

type Decided = Pick<DecidedReviewChange, 'outcome' | 'requested'>;

/** Index the sites once. A bulk operation can name every revision in a document. */
function indexDecisions(notes: readonly RevisionDecisionNote[]) {
  const accepted = new Set<string>();
  const indexed = notes.map((note) => {
    const sites = new Set<string>();
    const unscoped: TreeDocOp[] = [];
    for (const op of note.ops) {
      const insertions = acceptedRowInsertions(op);
      if (insertions) for (const id of insertions) accepted.add(id);
      if ('siteNodeIds' in op && op.siteNodeIds) {
        for (const id of op.siteNodeIds) sites.add(id);
      } else unscoped.push(op);
    }
    return { note, sites, unscoped };
  });
  const whole = notes.find(({ asked }) => asked === 'all');
  return (item: ReviewRevisionItem): Decided => {
    const key = reviewItemKey(item);
    const ids = revisionSiteNodeIdsOf(item);
    const named = notes.find(({ asked }) => typeof asked !== 'string' && asked.has(key));
    const target =
      named ??
      indexed.find(
        ({ note, sites, unscoped }) =>
          !note.swept?.has(key) && (ids.some((id) => sites.has(id)) || targets(unscoped, item))
      )?.note ??
      whole;
    // A rejected move can accept its source insertions. A change swept away
    // with removed content has no target and counts as rejected.
    return {
      outcome:
        target?.action === 'accept' || ids.some((id) => accepted.has(id)) ? 'accepted' : 'rejected',
      requested: !!named || typeof target?.asked === 'string',
    };
  };
}

function targets(ops: readonly TreeDocOp[], item: ReviewRevisionItem): boolean {
  return ops.some((op) => {
    switch (op.op) {
      case 'acceptAllRevisions':
      case 'rejectAllRevisions':
        return true;
      case 'acceptRevision':
      case 'rejectRevision':
        return item.addresses.some(
          ({ id, author, date }) =>
            id === op.revision.id &&
            author === op.revision.author &&
            (date ?? '') === (op.revision.date ?? '')
        );
      default:
        return false;
    }
  });
}
