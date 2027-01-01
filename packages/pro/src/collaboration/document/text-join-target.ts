/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { JoinedTextOrder } from './empty-join-order.ts';
import type { FollowingText, TextFollow } from './paragraph-text-follow.ts';
import { joinTarget } from './paragraph-text-follow-reads.ts';
import type { FollowAnchor } from './paragraph-text-moves.ts';
import type { TextIdentities } from './paragraph-text-identity.ts';
import type { LogicalId } from './identity.ts';

/** Where an undo or a paragraph join places text left in the removed paragraph. */
export interface TextJoinTarget {
  readonly paragraph: LogicalId;
  readonly atStart: boolean;
  /** Last character of the survivor, followed by earlier origins if the last character disappears. */
  readonly anchors?: readonly string[];
  /** A sequence and a Yjs write ID per join, from the outermost boundary to the innermost. */
  readonly joinRank?: readonly number[];
}

// Shared records can refer to each other. Bound the work even for a long acyclic chain.
const MAX_JOIN_DEPTH = 64;

/**
 * An empty paragraph (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) can itself join another
 * paragraph. Its start travels with that join. A participant who typed in a later empty
 * paragraph then sees their text after the text in the first one, at the same boundary.
 */
export class TextJoinTargets {
  private readonly order = new JoinedTextOrder();
  private readonly dependents = new Map<LogicalId, Set<LogicalId>>();
  private readonly inputs = new Map<LogicalId, Set<LogicalId>>();

  constructor(
    private readonly direct: (id: LogicalId) => TextJoinTarget | null,
    private readonly deleted: (id: LogicalId) => boolean,
    private readonly gone: (id: LogicalId) => boolean = deleted
  ) {}

  sourcesOf(id: LogicalId): ReadonlySet<LogicalId> | undefined {
    return this.dependents.get(id);
  }

  clear(): void {
    this.order.clear();
    this.dependents.clear();
    this.inputs.clear();
  }

  /** Resolve earlier adoptions before moving any source or reading its dependencies. */
  prepare(
    pending: Set<LogicalId>,
    read: (source: LogicalId) => TextIdentities | null,
    shownCopy: (identity: string) => LogicalId | null
  ): ReadonlyMap<LogicalId, TextJoinTarget | null> {
    const placements = new Map<LogicalId, TextJoinTarget | null>();
    for (const source of pending) {
      const text = read(source);
      const target = this.update(source, !!text);
      placements.set(source, target);
      this.order.update(source, target, text, shownCopy);
    }
    this.order.settle(pending);
    // A changed predecessor can also move an otherwise unchanged source.
    for (const source of pending) {
      const ordered = this.order.target(source);
      if (ordered) placements.set(source, ordered);
    }
    return placements;
  }

  /** The recorded boundary of active typing, before adjusting for earlier copies. */
  original(source: LogicalId): TextJoinTarget | undefined {
    return this.order.original(source);
  }

  placed(source: LogicalId): TextJoinTarget | null {
    return this.order.target(source) ?? this.read(source);
  }

  update(source: LogicalId, active: boolean): TextJoinTarget | null {
    for (const id of this.inputs.get(source) ?? []) {
      const sources = this.dependents.get(id);
      sources?.delete(source);
      if (!sources?.size) this.dependents.delete(id);
    }
    this.inputs.delete(source);
    if (!active) return null;
    return this.read(source, true);
  }

  /**
   * The removed paragraph that the joins of `source` end in, when no join recorded where that
   * one went: it held a node, as a tab, and no character, so its join moved that node.
   */
  movedBy(source: LogicalId): Pick<TextJoinTarget, 'paragraph' | 'joinRank'> | null {
    const seen = new Set<LogicalId>([source]);
    const ranks: (readonly number[])[] = [];
    for (let edge = this.direct(source); edge && seen.size <= MAX_JOIN_DEPTH; ) {
      const { paragraph, joinRank } = edge;
      if (!edge.atStart || !joinRank || seen.has(paragraph) || !this.deleted(paragraph)) break;
      seen.add(paragraph);
      ranks.push(joinRank);
      edge = this.direct(paragraph);
      if (!edge) return { paragraph, joinRank: ranks.reverse().flat() };
    }
    return null;
  }

  /** Resolve a proposed join without installing dependencies or writing shared keys. */
  canPlace(
    source: LogicalId,
    edge: TextJoinTarget,
    follow: Pick<TextFollow, 'shownCopy' | 'holdersOf'>,
    original: (identity: string) => LogicalId | null
  ): boolean {
    const into = this.read(source, false, edge);
    if (!into) return false;
    const anchored = joinTarget(into.anchors, follow, original, this.deleted);
    const target = anchored?.target ?? into.paragraph;
    // A paragraph can still belong to a cell in a removed table. Check the
    // ancestors of the resolved target before any part of the group runs.
    return target !== source && !this.gone(target);
  }

  read(source: LogicalId, track = false, edge = this.direct(source)): TextJoinTarget | null {
    if (!edge) return null;
    const seen = new Set<LogicalId>();
    if (track) this.inputs.set(source, seen);
    const ranks: (readonly number[])[] = [];
    let anchors: string[] | undefined;
    while (edge && seen.size < MAX_JOIN_DEPTH) {
      const id: LogicalId = edge.paragraph;
      if (id === source || seen.has(id)) return null;
      seen.add(id);
      if (track) {
        const sources = this.dependents.get(id) ?? new Set<LogicalId>();
        sources.add(source);
        this.dependents.set(id, sources);
      }
      if (edge.joinRank && (edge.atStart || edge.anchors?.length) && this.deleted(id)) {
        // A peer can type into an empty w:p (CT_P, ECMA-376 §17.3.1.22)
        // before joining the next paragraph. Its w:t (CT_Text, §17.3.3.31)
        // now names a letter in a paragraph another peer also removed.
        // Keep that letter first if it has a live copy. Otherwise follow the
        // recorded joins in order. A deletion alone supplies no destination.
        const parent: TextJoinTarget | null = this.direct(id);
        if (edge.atStart || (edge.joinRank[0] && parent?.joinRank?.[0])) {
          if (edge.anchors?.length) (anchors ??= []).push(...edge.anchors);
          ranks.push(edge.joinRank);
          edge = parent;
          continue;
        }
      }
      if (!ranks.length) return edge;
      if (!edge.joinRank) return null;
      // Lookup starts with the closest character. Paragraph order starts
      // with the outermost join, so the left word and its continuation stay together.
      const joinRank = [...edge.joinRank, ...ranks.reverse().flat()];
      if (!anchors) return { ...edge, joinRank };
      return { ...edge, anchors: anchors.concat(edge.anchors ?? []), joinRank };
    }
    return null;
  }
}

/** Place unseen typing after its adopted neighbor or the join's original boundary. */
export function placementAtJoin(
  source: LogicalId,
  id: string,
  into: TextJoinTarget | null,
  anchored: { identity: string; target: LogicalId; atStart?: true } | null,
  isDeleted: (id: LogicalId) => boolean,
  identities: TextIdentities,
  position: number
): (FollowAnchor & Pick<FollowingText, 'target' | 'atStart' | 'joinRank'>) | undefined {
  // Two offline joins can move consecutive words through different removed
  // paragraphs. The preceding word may itself follow a copy. Use that chain
  // for moved text without a destination, as for characters restored by undo.
  const chained =
    identities.restored[position] || (!into && identities.moved[position])
      ? identities.copiedAfter[position]?.[0]
      : undefined;
  const inFollowing = chained === undefined ? undefined : { identity: chained, before: false };
  if (into === null || into.paragraph === source) return inFollowing;
  const rank = into.joinRank ? { joinRank: into.joinRank } : {};
  if (anchored && anchored.target !== source) return { ...anchored, before: false, ...rank };
  if (isDeleted(into.paragraph)) return inFollowing;
  return {
    identity: into.anchors?.[0] ?? id,
    before: false,
    target: into.paragraph,
    ...(into.atStart ? { atStart: true as const } : {}),
    ...rank,
  };
}
