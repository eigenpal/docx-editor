/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Where a character shows that only copies in deleted paragraphs hold.
 *
 * Peers who join paragraphs (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) at once can each leave a
 * copy of one character (w:t, CT_Text, §17.3.3.31) in a paragraph another one removed. Each
 * copy shows as following text, and the copies can follow to different paragraphs. One of
 * those places shows the character, chosen by these rules, in order:
 *
 * 1. A copy that only goes with the text in front of it gives way (`besideOnly`).
 * 2. The rest of a copied text whose start moved on gives way (`rest`): the peer who moved the
 *    start left the rest, because another paragraph showed it then.
 * 3. A copy that follows a character further back gives way when a nearer one shows as
 *    following text (`nearer`): the text between them would show behind the copy.
 * 4. The copy in the paragraph with the lower ID shows.
 *
 * The original gives way to every copy. This reads only shared text, so every replica chooses
 * the same place.
 */
import type * as Y from 'yjs';
import { parseClientClock, type LogicalId } from './identity.ts';
import type { FollowingText } from './paragraph-text-follow-types.ts';
import type { Identity, TextIdentities } from './paragraph-text-identity.ts';
import { marksOfText } from './paragraph-text-marks.ts';

const NONE: readonly Identity[] = [];

export interface CopyPlace {
  readonly source: LogicalId;
  readonly target: LogicalId;
  /** The copy only goes with the text beside it (`FollowingText.besideOnly`). */
  readonly besideOnly: boolean;
  /** The copy stands behind the start of the text that a move copied with it. */
  readonly rest: boolean;
  /** The characters it went in after that are nearer than the one it follows. */
  readonly nearer: readonly Identity[];
}

/** Whether a character stands behind the start of the text a move copied with it. */
function isRestOfCopy(text: Y.Text | null, item: string | undefined): boolean {
  const id = text && item ? parseClientClock(item) : null;
  const origin = id ? marksOfText(text!).origin('move', id.client, id.clock) : null;
  return !!origin && origin.firstClock < id!.clock;
}

/** The place of the copies in one piece of following text of `source`. */
export function copyPlaceOf(
  text: Y.Text | null,
  identities: TextIdentities,
  following: FollowingText,
  target: LogicalId
): CopyPlace {
  const first = following.positions[0]!;
  let start = first;
  while (start > 0 && !identities.starts[start]) start -= 1;
  const after = identities.copiedAfter[start] ?? NONE;
  const at = after.indexOf(following.after);
  return {
    source: following.source,
    target,
    besideOnly: following.besideOnly === true,
    rest: isRestOfCopy(text, identities.items[first]),
    // A copy can stand after a deleted copy of the same character.
    nearer: at > 0 ? after.slice(0, at).filter((id) => !following.identities.includes(id)) : NONE,
  };
}

export class FollowingCopies {
  private readonly places = new Map<Identity, CopyPlace[]>();
  private readonly held = new Map<LogicalId, Set<Identity>>();
  /** The characters whose places changed since the last `moved`. */
  private readonly touched = new Set<Identity>();
  /** The paragraph that showed each character at the last `moved`. */
  private readonly shown = new Map<Identity, LogicalId>();

  get size(): number {
    return this.places.size;
  }

  has(identity: Identity): boolean {
    return this.places.has(identity);
  }

  /** The paragraph that shows the character as following text of a copy, or null. */
  targetOf(identity: Identity): LogicalId | null {
    return this.placeOf(identity)?.target ?? null;
  }

  /** The place that shows the character as following text of a copy, or null. */
  placeOf(identity: Identity): CopyPlace | null {
    const places = this.places.get(identity);
    if (!places) return null;
    let shown = places[0]!;
    for (const place of places) if (this.compare(shown, place) < 0) shown = place;
    return shown;
  }

  /** Negative when place `a` gives way to place `b`. */
  private compare(a: CopyPlace, b: CopyPlace): number {
    if (a.source === b.source) return 0;
    if (a.besideOnly !== b.besideOnly) return a.besideOnly ? -1 : 1;
    if (a.rest !== b.rest) return a.rest ? -1 : 1;
    const skips = (place: CopyPlace) => place.nearer.some((identity) => this.has(identity));
    if (skips(a) !== skips(b)) return skips(a) ? -1 : 1;
    return a.source < b.source ? 1 : -1;
  }

  /** `source` shows its copy of a character in `target`. Its first place for it counts. */
  add(identity: Identity, place: CopyPlace): void {
    const held = this.held.get(place.source) ?? new Set<Identity>();
    if (held.has(identity)) return;
    this.touched.add(identity);
    held.add(identity);
    this.held.set(place.source, held);
    const places = this.places.get(identity);
    if (places) places.push(place);
    else this.places.set(identity, [place]);
  }

  /** Forget every place of a source, before it is placed again. */
  remove(source: LogicalId): void {
    for (const identity of this.held.get(source) ?? []) {
      this.touched.add(identity);
      const left = this.places.get(identity)!.filter((place) => place.source !== source);
      if (left.length > 0) this.places.set(identity, left);
      else this.places.delete(identity);
    }
    this.held.delete(source);
  }

  /**
   * The characters that show in another place than at the last call, with who shows them now.
   * A source whose text names a nearer character holds copies, so each pass places it again.
   */
  moved(): { identity: Identity; targets: readonly LogicalId[] }[] {
    const found: { identity: Identity; targets: readonly LogicalId[] }[] = [];
    for (const identity of this.touched) {
      const target = this.targetOf(identity);
      if (target === (this.shown.get(identity) ?? null)) continue;
      if (target === null) this.shown.delete(identity);
      else this.shown.set(identity, target);
      found.push({
        identity,
        targets: (this.places.get(identity) ?? []).map((place) => place.target),
      });
    }
    this.touched.clear();
    return found;
  }

  clear(): void {
    this.places.clear();
    this.held.clear();
    this.touched.clear();
    this.shown.clear();
  }
}
