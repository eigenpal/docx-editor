/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { LogicalId } from './identity.ts';
import type { TextIdentities } from './paragraph-text-identity.ts';
import { compareJoinRanks } from './paragraph-text-follow-reads.ts';
import type { TextJoinTarget } from './text-join-target.ts';

interface Member {
  readonly source: LogicalId;
  readonly key: string;
  readonly target: TextJoinTarget;
  readonly adopted: string | null;
  previous: string | null;
}

/**
 * A peer can edit the first of several joined paragraphs before receiving the
 * others. That edit copies the visible text into the survivor (adoptFollowingText).
 * The next paragraph follows the last adopted character of the preceding joins,
 * even when a split moves the character. Undo removes the copy and its effect.
 *
 * Only active text sources take part. Update one boundary after collecting all
 * changes, so delivery order and registry iteration order cannot choose a neighbor.
 */
export class JoinedTextOrder {
  private readonly members = new Map<LogicalId, Member>();
  private readonly groups = new Map<string, Set<Member>>();
  private readonly changed = new Set<string>();

  clear(): void {
    this.members.clear();
    this.groups.clear();
    this.changed.clear();
  }

  update(
    source: LogicalId,
    target: TextJoinTarget | null,
    text: TextIdentities | null,
    shownCopy: (id: string) => LogicalId | null
  ): void {
    const old = this.members.get(source);
    if (old) {
      this.members.delete(source);
      const group = this.groups.get(old.key)!;
      group.delete(old);
      if (!group.size) this.groups.delete(old.key);
      this.changed.add(old.key);
    }
    if (!text || !target?.joinRank?.[0]) return;
    const key = target.atStart ? 'p:' + target.paragraph : 'c:' + target.anchors?.[0];
    let adopted: string | null = null;
    for (let at = text.ids.length - 1; at >= 0; at--) {
      const id = text.ids[at];
      if (!id || text.moved[at] || text.deleted[at]) continue;
      const copy = shownCopy(id);
      if (copy && copy !== source) {
        adopted = id;
        break;
      }
    }
    const group = this.groups.get(key) ?? new Set<Member>();
    const member = { source, key, target, adopted, previous: null };
    group.add(member);
    this.members.set(source, member);
    this.groups.set(key, group);
    this.changed.add(key);
  }

  settle(pending: Set<LogicalId>): void {
    for (const key of this.changed) {
      const group = this.groups.get(key);
      if (!group) continue;
      const order = [...group].sort(
        (a, b) =>
          compareJoinRanks(a.target.joinRank!, b.target.joinRank!) ||
          (a.source < b.source ? -1 : a.source > b.source ? 1 : 0)
      );
      let previous: string | null = null;
      for (const member of order) {
        if (member.previous !== previous) pending.add(member.source);
        member.previous = previous;
        if (member.adopted) previous = member.adopted;
      }
    }
    this.changed.clear();
  }

  /** Only a source with text left to forward participates in this order. */
  original(source: LogicalId): TextJoinTarget | undefined {
    return this.members.get(source)?.target;
  }

  target(source: LogicalId): TextJoinTarget | undefined {
    const member = this.members.get(source);
    if (!member?.previous) return member?.target;
    const { target, previous } = member;
    return { ...target, atStart: false, anchors: [previous, ...(target.anchors ?? [])] };
  }
}
