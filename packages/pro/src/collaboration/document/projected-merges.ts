/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The journal side of merged copies (`partitionWithMerges`): a winning property container shows
 * the children of the copies a concurrent peer wrote, and a winning `w:pgMar` shows the sides
 * they changed (`section-singletons.ts`).
 */
import type { LogicalId } from './identity.ts';
import type { JournalProjection } from './journal-projection.ts';
import type { DocumentRegistry } from './registry.ts';
import { mergesAttributes } from './section-singletons.ts';
import { MERGED_KINDS, mergesCopies, type ChildShell } from './singleton-children.ts';
import { splitMarkMoves } from './split-mark-moves.ts';

export interface ProjectedMergeContext {
  readonly registry: DocumentRegistry;
  readonly raw: JournalProjection;
  readonly kindOf: (id: LogicalId) => string | null;
  readonly shellOf: (id: LogicalId) => ChildShell | null;
  /** The hidden copies of each shown child of `parentId`, by index, as the rule lays it out. */
  readonly companionsOf: (
    parentId: LogicalId,
    children: readonly LogicalId[]
  ) => ReadonlyMap<number, readonly number[]>;
}

export interface ProjectedMerges {
  /** The children a winning property container shows from its hidden copies, in shared state. */
  readonly childrenOf: (containerId: LogicalId) => LogicalId[];
  readonly copiesOf: (containerId: LogicalId) => LogicalId[];
  /**
   * The hidden copies an attribute write to `id` goes to as well. A side of a merged `w:pgMar`
   * can show a copy's value, and the author's write has to hold on every copy, or the copy's
   * value shows again when the author writes the implicit value.
   */
  readonly mirrorsOf: (id: LogicalId) => LogicalId[];
}

export function projectedMerges(context: ProjectedMergeContext): ProjectedMerges {
  const { registry, raw, kindOf, shellOf, companionsOf } = context;
  const copiesOf = (containerId: LogicalId): LogicalId[] => {
    const kind = kindOf(containerId);
    if (kind === 'generic') {
      const shell = shellOf(containerId);
      if (!shell || !mergesCopies(shell)) return [];
    } else if (!kind || !MERGED_KINDS.has(kind)) return [];
    const parentId = registry.parentOf(containerId);
    const parent = parentId ? raw.node(parentId) : null;
    if (!parentId || !parent || parent.isText) return [];
    const copies = companionsOf(parentId, parent.children).get(
      parent.children.indexOf(containerId)
    );
    // A copy that shows on another paragraph mark (`split-mark-moves.ts`) merges nowhere here.
    const moves = splitMarkMoves(registry);
    return (copies ?? [])
      .map((index) => parent.children[index]!)
      .filter((id) => !moves.movedOut(parentId, id));
  };
  const childrenOf = (containerId: LogicalId): LogicalId[] => {
    const out: LogicalId[] = [];
    for (const copyId of copiesOf(containerId)) {
      const copy = raw.node(copyId);
      if (copy && !copy.isText) out.push(...copy.children);
    }
    return out;
  };
  const mirrorsOf = (id: LogicalId): LogicalId[] => {
    if (kindOf(id) !== 'generic') return [];
    const shell = shellOf(id);
    if (!shell || !mergesAttributes(shell)) return [];
    // A copy can also sit in a hidden copy of the parent, as when two participants each added
    // the body's `w:sectPr`. It is written where it is listed: moving the parent copy's other
    // children would keep them from its author's undo.
    const parentId = registry.parentOf(id);
    const nested = parentId
      ? childrenOf(parentId).filter((child) => {
          const other = shellOf(child);
          return child !== id && other !== null && mergesAttributes(other);
        })
      : [];
    return [...new Set([...copiesOf(id), ...nested])];
  };
  return { childrenOf, copiesOf, mirrorsOf };
}
