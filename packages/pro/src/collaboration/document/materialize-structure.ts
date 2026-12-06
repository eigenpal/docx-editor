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
 * Two parentless shapes are not a lost create, and keep the pass incremental:
 *
 * - A node that this change took out of a shown parent (`leftShownParent`). An undo of a
 *   paragraph split, or of any insert, does this: it keeps the record for a redo.
 * - A node that an earlier pass already found loose. It is a reachability candidate of
 *   every incremental pass until it is placed again, so a later write to its record, as the
 *   rest of that undo makes, needs no full pass.
 *
 * In a long document a full pass is one long task on each replica, so these two shapes made
 * each undo of a new paragraph block the page.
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
  /** The nodes the last pass found loose. */
  readonly loose: ReadonlySet<LogicalId>;
  /** The last build of a node. */
  readonly built: (id: LogicalId) => OoxmlNode | undefined;
}

export function structureArrived(view: StructureView, rawDirty: ReadonlySet<LogicalId>): boolean {
  for (const id of rawDirty) {
    if (view.partRoots.has(id)) return true;
    if (view.registry.parentOf(id) !== null || view.registry.isTombstoned(id)) continue;
    if (view.loose.has(id) || leftShownParent(view, id, rawDirty)) continue;
    return true;
  }
  return false;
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
  if (parent === undefined || !rawDirty.has(parent)) return false;
  const built = view.built(parent);
  if (!built || built.kind === 'textValue' || !built.children.some((c) => idOf(c) === id)) {
    return false;
  }
  let at: LogicalId | null = parent;
  for (let depth = 0; at !== null && depth < view.registry.limits.maxTreeDepth; depth++) {
    if (view.registry.isTombstoned(at)) return false;
    if (view.partRoots.has(at)) return true;
    at = view.registry.parentOf(at);
  }
  return false;
}
