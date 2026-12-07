/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Whether a change can hold a lost concurrent first-create, which only a full pass repairs.
 *
 * Two shapes signal it: a part root was written, or a written node has no parent at all.
 * Both read `rawDirty`, the ids shared state reported: every ancestor-expanded edit reaches
 * a part root, which has no parent, so that set would make no pass incremental.
 *
 * A parentless node is not a lost create when the pass can see it leave a shown parent
 * (`leftShownParent`). An undo of a paragraph split, or of any insert, does this: it takes
 * the node out of its parent's child array and keeps the record for a redo. The rest of
 * that undo can write the record again in a later transaction, when the parent no longer
 * changes, so the node stays known until a parent lists it again or no pass finds it loose.
 *
 * The undo also takes each child out of the new node when that child was made in the same
 * step, such as the paragraph properties a split copies into the new paragraph. Such a child
 * left a parent that itself left in this change (`leftWithShownParent`), so the whole
 * subtree leaves with its root and the pass stays incremental too. No pass reaches such a
 * child, so it stays known for the next pass only; a later write to it alone takes the full pass.
 *
 * Any other parentless node still takes the full pass. A node that was loose from the
 * start, such as the member of a concurrent first-create, is one. In a long document a full
 * pass is one long task on each replica, so each undo of a new paragraph blocked the page.
 */
import type { OoxmlNode } from '@docx-editor.dev/core/store';
import { idOf, type LogicalId } from './identity.ts';
import type { DocumentRegistry } from './registry.ts';

export interface StructureView {
  readonly registry: DocumentRegistry;
  /** The part roots of shared state now. */
  readonly partRoots: ReadonlySet<LogicalId>;
  /** The parent that showed each node in the last tree. */
  readonly shownUnder: ReadonlyMap<LogicalId, LogicalId>;
  /** The nodes the last pass found loose. A node a pass saw leave stays known while loose. */
  readonly loose: ReadonlySet<LogicalId>;
  /** The last build of a node. */
  readonly built: (id: LogicalId) => OoxmlNode | undefined;
}

export class StructureWatch {
  /** Nodes a pass saw leave a shown parent, which no parent lists since. */
  private readonly left = new Set<LogicalId>();

  arrived(view: StructureView, rawDirty: ReadonlySet<LogicalId>): boolean {
    for (const id of this.left) {
      const listed = view.registry.parentOf(id) !== null;
      if (listed || view.registry.isTombstoned(id) || !view.loose.has(id)) this.left.delete(id);
    }
    const arrived = [...rawDirty].some((id) => this.lostCreate(view, id, rawDirty));
    // A full pass reads everything again, so it keeps no node as known.
    if (arrived) this.left.clear();
    return arrived;
  }

  private lostCreate(
    view: StructureView,
    id: LogicalId,
    rawDirty: ReadonlySet<LogicalId>
  ): boolean {
    if (view.partRoots.has(id)) return true;
    if (view.registry.parentOf(id) !== null || view.registry.isTombstoned(id)) return false;
    if (this.left.has(id)) return false;
    if (!leftShownParent(view, id, rawDirty) && !this.leftWithShownParent(view, id, rawDirty)) {
      return true;
    }
    this.left.add(id);
    return false;
  }

  /**
   * Whether `id` left the child array of a shown parent that itself left its own parent in
   * this change. Neither shows any more, so the incremental pass reaches the same tree as a
   * full pass. The walk goes up through parents that left, to the one that left a parent
   * that is still shown.
   */
  private leftWithShownParent(
    view: StructureView,
    id: LogicalId,
    rawDirty: ReadonlySet<LogicalId>
  ): boolean {
    let child = id;
    for (let depth = 0; depth < view.registry.limits.maxTreeDepth; depth++) {
      const parent = view.shownUnder.get(child);
      if (parent === undefined || !listedInChangedBuild(view, parent, child, rawDirty)) {
        return false;
      }
      if (view.registry.parentOf(parent) !== null || view.registry.isTombstoned(parent)) {
        return false;
      }
      if (this.left.has(parent) || leftShownParent(view, parent, rawDirty)) return true;
      child = parent;
    }
    return false;
  }
}

/** Whether `parent` changed in this pass and its last build showed `child`. */
function listedInChangedBuild(
  view: StructureView,
  parent: LogicalId,
  child: LogicalId,
  rawDirty: ReadonlySet<LogicalId>
): boolean {
  if (!rawDirty.has(parent)) return false;
  const built = view.built(parent);
  return (
    built !== undefined &&
    built.kind !== 'textValue' &&
    built.children.some((c) => idOf(c) === child)
  );
}

/**
 * Whether `id` is a node the last tree showed, which has just left that parent's child array.
 *
 * Its parent's own record changed, so the parent takes the full node rebuild. The parent's
 * cached build still lists the node, so that rebuild records it as a dropped child, which
 * makes it a reachability candidate of the incremental pass, as any deleted child is. The
 * parent has to reach a part through live parents, or the rebuild would not run.
 */
function leftShownParent(
  view: StructureView,
  id: LogicalId,
  rawDirty: ReadonlySet<LogicalId>
): boolean {
  const parent = view.shownUnder.get(id);
  if (parent === undefined || !listedInChangedBuild(view, parent, id, rawDirty)) return false;
  let at: LogicalId | null = parent;
  for (let depth = 0; at !== null && depth < view.registry.limits.maxTreeDepth; depth++) {
    if (view.registry.isTombstoned(at)) return false;
    if (view.partRoots.has(at)) return true;
    at = view.registry.parentOf(at);
  }
  return false;
}
