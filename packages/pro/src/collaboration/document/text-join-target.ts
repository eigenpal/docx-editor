/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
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
  private readonly dependents = new Map<LogicalId, Set<LogicalId>>();
  private readonly inputs = new Map<LogicalId, Set<LogicalId>>();

  constructor(
    private readonly direct: (id: LogicalId) => TextJoinTarget | null,
    private readonly deleted: (id: LogicalId) => boolean
  ) {}

  sourcesOf(id: LogicalId): ReadonlySet<LogicalId> | undefined {
    return this.dependents.get(id);
  }

  clear(): void {
    this.dependents.clear();
    this.inputs.clear();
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

  read(source: LogicalId, track = false): TextJoinTarget | null {
    let edge = this.direct(source);
    if (!edge) return null;
    const seen = new Set<LogicalId>();
    if (track) this.inputs.set(source, seen);
    const ranks: number[][] = [];
    while (edge && seen.size < MAX_JOIN_DEPTH) {
      const id: LogicalId = edge.paragraph;
      if (id === source || seen.has(id)) return null;
      seen.add(id);
      if (track) {
        const sources = this.dependents.get(id) ?? new Set<LogicalId>();
        sources.add(source);
        this.dependents.set(id, sources);
      }
      if (!edge.joinRank || !edge.atStart || !this.deleted(id)) {
        if (!ranks.length) return edge;
        if (!edge.joinRank) return null;
        return { ...edge, joinRank: [...edge.joinRank, ...ranks.reverse().flat()] };
      }
      ranks.push([...edge.joinRank]);
      edge = this.direct(id);
    }
    return null;
  }
}
