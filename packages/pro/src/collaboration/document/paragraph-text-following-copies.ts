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
 * those places shows the character. A copy that follows the text it went in after comes before
 * one that has no place of its own and only goes with its neighbor (`besideOnly`). Between two
 * copies of the same kind, the one in the paragraph with the lower ID shows. The original gives
 * way to every copy. This reads only shared text, so every replica chooses the same place.
 */
import type { LogicalId } from './identity.ts';
import type { Identity } from './paragraph-text-identity.ts';

interface Place {
  readonly source: LogicalId;
  readonly target: LogicalId;
  /** The copy only goes with the text beside it (`FollowingText.besideOnly`). */
  readonly besideOnly: boolean;
}

export class FollowingCopies {
  private readonly places = new Map<Identity, Place[]>();
  private readonly held = new Map<LogicalId, Set<Identity>>();
  /** The place of each character this pass changed, as it was before. */
  private readonly before = new Map<Identity, LogicalId | null>();

  get size(): number {
    return this.places.size;
  }

  has(identity: Identity): boolean {
    return this.places.has(identity);
  }

  /** The paragraph that shows the character as following text of a copy, or null. */
  targetOf(identity: Identity): LogicalId | null {
    let shown: Place | null = null;
    for (const place of this.places.get(identity) ?? []) {
      if (
        !shown ||
        (place.besideOnly === shown.besideOnly ? place.source < shown.source : shown.besideOnly)
      )
        shown = place;
    }
    return shown?.target ?? null;
  }

  startPass(): void {
    this.before.clear();
  }

  /** `source` shows its copy of a character in `target`. Its first place for it counts. */
  add(identity: Identity, place: Place): void {
    const held = this.held.get(place.source) ?? new Set<Identity>();
    if (held.has(identity)) return;
    this.note(identity);
    held.add(identity);
    this.held.set(place.source, held);
    const places = this.places.get(identity);
    if (places) places.push(place);
    else this.places.set(identity, [place]);
  }

  /** Forget every place of a source, before it is placed again. */
  remove(source: LogicalId): void {
    for (const identity of this.held.get(source) ?? []) {
      this.note(identity);
      const left = this.places.get(identity)!.filter((place) => place.source !== source);
      if (left.length > 0) this.places.set(identity, left);
      else this.places.delete(identity);
    }
    this.held.delete(source);
  }

  /** The characters that show in another place than before the pass, with who shows them now. */
  *moved(): Generator<{ identity: Identity; targets: readonly LogicalId[] }> {
    for (const [identity, target] of this.before) {
      if (target === this.targetOf(identity)) continue;
      yield { identity, targets: (this.places.get(identity) ?? []).map((place) => place.target) };
    }
  }

  clear(): void {
    this.places.clear();
    this.held.clear();
    this.before.clear();
  }

  private note(identity: Identity): void {
    if (!this.before.has(identity)) this.before.set(identity, this.targetOf(identity));
  }
}
