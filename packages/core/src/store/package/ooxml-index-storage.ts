import type { OoxmlElement, OoxmlNode } from './ooxml-tree.ts';
import { MAX_XML_DEPTH } from './xml-reader.ts';

/**
 * A node/parent index for one tree state, so lookups stop re-walking the whole part.
 *
 * Keyed WEAKLY on the root: an edit produces a new root, which lazily gets a new index on
 * its first lookup, and superseded revisions release theirs with the tree. Within one tree
 * state — validate, then apply, then rebuild, all against the same part — every lookup
 * after the first is a map hit, which is what turns an op from several full-tree walks
 * into at most one.
 *
 * Duplicate ids keep FIRST-in-document-order semantics, matching the walk this replaces:
 * the validator is what reports duplicates, a lookup just has to be deterministic.
 */
export interface PartIndex {
  readonly nodes: Map<string, OoxmlNode>;
  uniqueIds: boolean;
  /**
   * Child id to PARENT ID — the id, not the object. A rebuilt ancestor keeps its id, so
   * the thousands of untouched siblings under it keep valid parent entries with no work
   * at all; storing the parent object meant every rebuild of a wide element (the body,
   * on every paragraph edit) had to rewrite one entry per child.
   *
   * Only parents a node's id does not already name are stored: a parsed id is a path
   * (`…#0.1.2` sits in `…#0.1`), so most nodes need no entry. Read through `parentIdOf`,
   * write through `setParentId`.
   */
  readonly parents: Map<string, string>;
  /**
   * The next minted-id counter known to be past every allocation so far.
   *
   * Carried on the index — which the diff patch hands from tree state to tree state — so
   * each allocator resumes where the last one stopped. Restarting at zero made every mint
   * probe the whole run of previously minted ids: in a document built by editing, that was
   * millions of taken-id checks per paste. Monotone, so freed counters are never reused,
   * which prevents reuse of identities retained by collaboration. Rebuilt indexes share
   * the frontier with every root in the same edit lineage.
   */
  readonly mintState: { frontier: number };
}

export const partIndexes = new WeakMap<OoxmlElement, PartIndex>();

// Preview edits and undo can revisit an old root after its index moved. Keep allocations
// monotone across that lineage: collaboration retains identities for removed nodes too.
export const mintStates = new WeakMap<OoxmlElement, { frontier: number }>();

// A negative result stops the scan. A wide body usually exceeds the budget at once.
function remainingNodeBudget(node: OoxmlNode, budget: number): number {
  if (node.kind === 'textValue') return budget - 1;
  if (node.children.length >= budget) return -1;
  let left = budget - 1;
  for (const child of node.children) {
    left = remainingNodeBudget(child, left);
    if (left < 0) break;
  }
  return left;
}

/**
 * Redo can replace all blocks of w:body (CT_Body, ECMA-376 Part 1 §17.2.2)
 * with one paragraph. Let the next lookup index that small tree instead of
 * removing thousands of entries. Keep the allocation history in mintStates.
 */
export function discardLargeIndexForSmallRestore(
  current: OoxmlElement,
  restored: OoxmlElement
): boolean {
  const index = partIndexes.get(current);
  // Require at least a 32-fold reduction and check at most 128 nodes on a normal undo.
  if (!index || index.nodes.size < 4096 || remainingNodeBudget(restored, 128) < 0) return false;
  return partIndexes.delete(current);
}

// Bound temporary references when a peer replaces most of a document.
const MAX_PATCH = 256;

// A peer typing inside w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31)
// usually keeps every id in its original position. Prove this directly
// against the validated predecessor, including the text value id. This
// avoids building the predecessor's whole index just as it leaves use.
function keepsIds(
  before: OoxmlNode,
  after: OoxmlNode,
  depth: number,
  updates?: OoxmlNode[]
): boolean {
  if (before === after) return true;
  if (depth > MAX_XML_DEPTH || before.id !== after.id || before.kind !== after.kind) return false;
  if (updates && updates.length <= MAX_PATCH) updates.push(after);
  if (before.kind === 'textValue' || after.kind === 'textValue') return true;
  if (before.children.length !== after.children.length) return false;
  for (let index = 0; index < before.children.length; index++) {
    const child = before.children[index]!;
    const next = after.children[index]!;
    if (child !== next && !keepsIds(child, next, depth + 1, updates)) return false;
  }
  return true;
}

/**
 * A matching id at every position proves uniqueness by the predecessor.
 * Collect changed pointers only for a live index and a pending installation.
 * No lookup changes until the whole package has passed validation.
 */
export function preservesNodeIds(
  before: OoxmlElement,
  after: OoxmlElement,
  onInstall?: (() => void)[]
): boolean {
  const index = onInstall && partIndexes.get(before);
  const updates: OoxmlNode[] | undefined =
    index?.uniqueIds && !partIndexes.has(after) ? [] : undefined;
  if (!keepsIds(before, after, 0, updates)) return false;
  if (index && onInstall && updates && updates.length <= MAX_PATCH) {
    onInstall.push(() => {
      if (partIndexes.get(before) !== index || partIndexes.has(after)) return;
      partIndexes.delete(before);
      // The parent edges did not change. A leaf without an entry still
      // resolves through its updated parent. Preserve the incoming root's
      // own allocation history, exactly as a fresh index build would.
      for (const node of updates) if (index.nodes.has(node.id)) index.nodes.set(node.id, node);
      const mintState = mintStates.get(after) ?? { frontier: 0 };
      mintStates.set(after, mintState);
      partIndexes.set(after, { ...index, mintState });
    });
  }
  return true;
}

export function changedChildren(
  oldChildren: readonly OoxmlNode[],
  newChildren: readonly OoxmlNode[]
) {
  // Trim the identical prefix and suffix by OBJECT identity before pairing anything. An
  // edit to a wide element replaces one child among thousands — the body loses or gains a
  // paragraph — and an identical child under the same parent id needs no entry touched at
  // all. Pairing maps are then built only over the changed window, so a rebuild costs the
  // window plus pointer comparisons, not one map operation per sibling.
  const shorter = Math.min(oldChildren.length, newChildren.length);
  let first = 0;
  while (first < shorter && oldChildren[first] === newChildren[first]) first += 1;
  let oldPast = oldChildren.length;
  let newPast = newChildren.length;
  while (
    oldPast > first &&
    newPast > first &&
    oldChildren[oldPast - 1] === newChildren[newPast - 1]
  ) {
    oldPast -= 1;
    newPast -= 1;
  }
  return { first, oldPast, newPast };
}
