/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { LogicalId } from './identity.ts';
import { isCopyAt, type Identity, type TextIdentities } from './paragraph-text-identity.ts';
import type { FollowAnchor } from './paragraph-text-moves.ts';

/** Text typed in a source with the anchors it can follow by. */
export interface TypedOriginal {
  readonly source: LogicalId;
  readonly anchors: readonly FollowAnchor[];
}

/**
 * For each w:t character (CT_Text, ECMA-376 Part 1 §17.3.3.31) typed with anchors in a source,
 * the sources that hold it so: such text follows by its own anchors. Only sources whose text
 * changed since the last read are read again.
 */
export class TypedOriginals {
  private readonly anchored = new Map<Identity, TypedOriginal[]>();
  /** The identities each source has entries for in `anchored`. */
  private readonly idsOf = new Map<LogicalId, Identity[]>();
  /** Sources whose entries are out of date; every source until the first read. */
  private readonly stale = new Set<LogicalId>();
  private built = false;

  constructor(
    private readonly sources: ReadonlySet<LogicalId>,
    private readonly identitiesOf: (source: LogicalId) => TextIdentities | null
  ) {}

  /** A paragraph's text changed. */
  changed(paragraphId: LogicalId): void {
    this.stale.add(paragraphId);
  }

  clear(): void {
    this.anchored.clear();
    this.idsOf.clear();
    this.stale.clear();
    this.built = false;
  }

  /** The sources that hold a character typed there with anchors. */
  of(identity: Identity): readonly TypedOriginal[] {
    if (!this.built) {
      this.built = true;
      for (const source of this.sources) this.stale.add(source);
    }
    for (const source of this.stale) this.read(source);
    this.stale.clear();
    return this.anchored.get(identity) ?? [];
  }

  /** Replace one source's entries with what its text holds now. */
  private read(source: LogicalId): void {
    for (const id of this.idsOf.get(source) ?? []) {
      const kept = (this.anchored.get(id) ?? []).filter((entry) => entry.source !== source);
      if (kept.length > 0) this.anchored.set(id, kept);
      else this.anchored.delete(id);
    }
    this.idsOf.delete(source);
    const identities = this.sources.has(source) ? this.identitiesOf(source) : null;
    if (!identities) return;
    const ids = new Set<Identity>();
    let anchors: readonly FollowAnchor[] | null = null;
    identities.ids.forEach((id, position) => {
      if (identities.starts[position]) anchors = identities.anchors[position] ?? null;
      if (!id || isCopyAt(identities, position) || !anchors) return;
      const holders = this.anchored.get(id) ?? [];
      holders.push({ source, anchors });
      this.anchored.set(id, holders);
      ids.add(id);
    });
    if (ids.size > 0) this.idsOf.set(source, [...ids]);
  }
}
