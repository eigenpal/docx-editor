/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Show the blocks a peer put into a block container while another peer removed it.
 *
 * A block-level structured document tag (`sdt`, ECMA-376 Part 1 §17.5.2.29, `CT_SdtBlock`)
 * holds paragraphs and tables in its `sdtContent` (§17.5.2.34, `CT_SdtContentBlock`). A block
 * custom XML element (`customXml`, §17.5.1.6, `CT_CustomXmlBlock`) holds them directly. Both
 * are wrappers: removing one and keeping its content puts the blocks where the wrapper was.
 * The removal moves the blocks the remover saw and tombstones the wrapper. A block another
 * peer added or moved into the wrapper at the same time stays listed only under it, and so
 * showed nowhere: both peers converged without it.
 *
 * Such a block shows beside its nearest former sibling that still shows, so the removal keeps
 * it at the wrapper's position, as it keeps the blocks the remover saw. A sibling that a merge
 * replaced (`replacedBy`) counts as its survivor. When no former sibling shows, the block stays
 * hidden: the remover deleted the wrapper with its content, and the delete wins, as it wins
 * over typing in a deleted paragraph, row, or table. A range delete that also joins every
 * paragraph of the wrapper into one outside it unlists them all, so it leaves no sibling to
 * place the block by, and the block stays hidden too.
 *
 * This is a read rule over shared state alone. Every replica derives the same placement, a
 * late joiner too, and an undo of either edit takes it away again. It writes nothing.
 */

import type { LogicalId } from './identity.ts';
import type { DocumentRegistry } from './registry.ts';
import { isNodeMap, namespaceIdOf, nodeRecordUndone, readNodeShell } from './schema.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W_ID = namespaceIdOf(W);
const BLOCK_KINDS = new Set(['paragraph', 'table']);
const WRAPPERS = new Set(['sdt', 'customXml']);

/** Show `id` right after or right before `anchor` in the parent that shows the anchor. */
export interface UnwrappedPlacement {
  readonly id: LogicalId;
  readonly anchor: LogicalId;
  readonly side: 'after' | 'before';
}

type Shell = { readonly kind: string; readonly namespaceId: string; readonly localName: string };

function shellOf(registry: DocumentRegistry, id: LogicalId): Shell | null {
  const record = registry.schema.nodes.get(id);
  return isNodeMap(record) ? readNodeShell(record) : null;
}

function isWrapper(shell: Shell | null): boolean {
  return !!shell && shell.namespaceId === W_ID && WRAPPERS.has(shell.localName);
}

function isBlock(shell: Shell | null): boolean {
  return !!shell && (BLOCK_KINDS.has(shell.kind) || isWrapper(shell));
}

/** The arrays that hold a wrapper's blocks: its `sdtContent`, or the custom XML element. */
function holdersOf(registry: DocumentRegistry, wrapper: LogicalId, shell: Shell): LogicalId[] {
  if (shell.localName === 'customXml') return [wrapper];
  return (registry.nodeShape(wrapper)?.children ?? []).filter((id) => {
    const child = shellOf(registry, id);
    return child?.namespaceId === W_ID && child.localName === 'sdtContent';
  });
}

/** The blocks each parent shows from removed wrappers, derived again after each change. */
export class UnwrappedContent {
  /** Tombstoned wrappers. Few: one per removed control, and most of them hold nothing new. */
  private readonly wrappers = new Set<LogicalId>();
  private placements = new Map<LogicalId, readonly UnwrappedPlacement[]>();
  private structureVersion = -1;

  /** What `parentId` shows from removed wrappers, in the order to insert it. */
  placementsFor(parentId: LogicalId): readonly UnwrappedPlacement[] {
    return this.placements.get(parentId) ?? [];
  }

  /**
   * `childIds` with each block `parentId` shows from a removed wrapper inserted beside its
   * anchor, and added to `listed`. A block whose anchor this parent does not show waits.
   */
  insertInto(parentId: LogicalId, childIds: LogicalId[], listed: Set<LogicalId>): LogicalId[] {
    const placements = this.placements.get(parentId);
    if (!placements) return childIds;
    const result = [...childIds];
    for (const { id, anchor, side } of placements) {
      if (listed.has(id)) continue;
      const at = result.indexOf(anchor);
      if (at < 0) continue;
      result.splice(side === 'after' ? at + 1 : at, 0, id);
      listed.add(id);
    }
    return result;
  }

  /**
   * Bring the index up to date, and name each parent whose placements moved.
   *
   * `full` reads every record, as a pass without a cache does; otherwise the changed ids say
   * which wrappers a tombstone came or went on. The placements only move with structure, so a
   * keystroke reads nothing here.
   */
  update(registry: DocumentRegistry, changed: ReadonlySet<LogicalId>, full: boolean): LogicalId[] {
    const ids = full ? registry.allLogicalIds() : changed;
    if (full) this.wrappers.clear();
    for (const id of ids) {
      if (registry.isTombstoned(id) && isWrapper(shellOf(registry, id))) this.wrappers.add(id);
      else this.wrappers.delete(id);
    }
    if (!full && registry.structureVersion === this.structureVersion) return [];
    this.structureVersion = registry.structureVersion;
    const next = this.compute(registry);
    const moved = new Set<LogicalId>();
    for (const [parent, list] of next) {
      if (!samePlacements(this.placements.get(parent), list)) moved.add(parent);
    }
    for (const parent of this.placements.keys()) if (!next.has(parent)) moved.add(parent);
    this.placements = next;
    return [...moved];
  }

  private compute(registry: DocumentRegistry): Map<LogicalId, UnwrappedPlacement[]> {
    const next = new Map<LogicalId, UnwrappedPlacement[]>();
    if (this.wrappers.size === 0) return next;
    const reads = new ShownReads(registry);
    // Sorted, so two wrappers that both list one block place it the same way on every replica.
    for (const wrapper of [...this.wrappers].sort()) {
      const shell = shellOf(registry, wrapper);
      if (!shell || !registry.isTombstoned(wrapper)) continue;
      for (const holder of holdersOf(registry, wrapper, shell)) {
        placeHeld(reads, registry.nodeShape(holder)?.children ?? [], holder, next);
      }
    }
    return next;
  }
}

function placeHeld(
  reads: ShownReads,
  held: readonly LogicalId[],
  holder: LogicalId,
  next: Map<LogicalId, UnwrappedPlacement[]>
): void {
  // The parent each held block shows in, once known: an earlier rescued block anchors the next.
  const shownIn = new Map<LogicalId, LogicalId>();
  const lost: number[] = [];
  held.forEach((id, index) => {
    const parent = reads.shownParent(id, holder);
    if (parent) shownIn.set(id, parent);
    else if (reads.rescuable(id)) lost.push(index);
  });
  for (const index of lost) {
    const id = held[index]!;
    if (reads.taken.has(id)) continue;
    const placement = anchorFor(reads, held, index, holder, shownIn);
    if (!placement) continue;
    reads.taken.add(id);
    shownIn.set(id, placement.parent);
    const list = next.get(placement.parent) ?? [];
    list.push({ id, anchor: placement.anchor, side: placement.side });
    next.set(placement.parent, list);
  }
}

function anchorFor(
  reads: ShownReads,
  held: readonly LogicalId[],
  index: number,
  holder: LogicalId,
  shownIn: ReadonlyMap<LogicalId, LogicalId>
): { anchor: LogicalId; parent: LogicalId; side: 'after' | 'before' } | null {
  const resolve = (id: LogicalId): { anchor: LogicalId; parent: LogicalId } | null => {
    const known = shownIn.get(id);
    if (known) return { anchor: id, parent: known };
    const survivor = reads.survivorOf(id);
    if (survivor === null) return null;
    const parent = reads.shownParent(survivor, holder);
    return parent ? { anchor: survivor, parent } : null;
  };
  for (let at = index - 1; at >= 0; at -= 1) {
    const found = resolve(held[at]!);
    if (found) return { ...found, side: 'after' };
  }
  for (let at = index + 1; at < held.length; at += 1) {
    if (reads.rescuable(held[at]!) && !shownIn.has(held[at]!)) continue;
    const found = resolve(held[at]!);
    if (found) return { ...found, side: 'before' };
  }
  return null;
}

/** Reachability reads for one computation, from the listings index and the tombstones. */
class ShownReads {
  readonly taken = new Set<LogicalId>();
  private readonly roots: ReadonlySet<LogicalId>;
  private readonly reached = new Map<LogicalId, boolean>();
  private adopted: Set<LogicalId> | null = null;

  constructor(private readonly registry: DocumentRegistry) {
    this.roots = new Set(registry.partEntries().map((entry) => entry.rootLogicalId));
  }

  /** Whether a part root reaches `id` through live parents. */
  private reaches(id: LogicalId): boolean {
    const path: LogicalId[] = [];
    let at: LogicalId | null = id;
    let result = false;
    while (at !== null && path.length < this.registry.limits.maxTreeDepth) {
      const known = this.reached.get(at);
      if (known !== undefined) {
        result = known;
        break;
      }
      if (this.registry.isTombstoned(at)) break;
      path.push(at);
      if (this.roots.has(at)) {
        result = true;
        break;
      }
      at = this.registry.parentOf(at);
    }
    for (const step of path) this.reached.set(step, result);
    return result;
  }

  /** The live parent, other than `holder`, whose current child array lists `id`. */
  shownParent(id: LogicalId, holder: LogicalId): LogicalId | null {
    if (this.registry.isTombstoned(id)) return null;
    for (const parent of this.registry.listingParents(id)) {
      if (parent === holder) continue;
      if (!this.registry.nodeShape(parent)?.children.includes(id)) continue;
      if (this.reaches(parent)) return parent;
    }
    return null;
  }

  /** A live block that no live parent shows, no survivor adopts, and no undo took out. */
  rescuable(id: LogicalId): boolean {
    if (this.registry.isTombstoned(id) || !this.registry.hasNode(id)) return false;
    if (!isBlock(shellOf(this.registry, id))) return false;
    if (nodeRecordUndone(this.registry.schema.nodes.get(id))) return false;
    if (!this.adopted) {
      this.adopted = new Set([...this.registry.adoptionIndex().values()].flat());
    }
    return !this.adopted.has(id);
  }

  /** The node a removed sibling's content went to in a join, following the chain. */
  survivorOf(id: LogicalId): LogicalId | null {
    let at = id;
    for (let step = 0; step < this.registry.limits.maxTreeDepth; step += 1) {
      if (!this.registry.isTombstoned(at)) return step === 0 ? null : at;
      const next = this.registry.replacedByOf(at);
      if (next === null || next === id) return null;
      at = next;
    }
    return null;
  }
}

function samePlacements(
  before: readonly UnwrappedPlacement[] | undefined,
  after: readonly UnwrappedPlacement[]
): boolean {
  if (!before || before.length !== after.length) return false;
  return before.every(
    (entry, index) =>
      entry.id === after[index]!.id &&
      entry.anchor === after[index]!.anchor &&
      entry.side === after[index]!.side
  );
}
