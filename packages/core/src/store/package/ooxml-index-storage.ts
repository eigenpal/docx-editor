import { namesParent, readNodesNamingParents } from './ooxml-read-metadata.ts';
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
  /**
   * `nodes` holds only what was read or edited. Every other node is found through its parent,
   * which its id names. A parsed part starts this way (see `readIndexOf`), and so do the
   * blocks a large delete keeps.
   */
  readonly sparse?: boolean;
  /** In a sparse index, the wide parents whose children all have an entry in `nodes`. */
  readonly listed?: Set<string>;
  /** In a sparse index of a parsed part, the nodes the reader built. */
  readonly readNodes?: number;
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

/**
 * The index of a part the XML reader built, without a walk. The reader names each node by the
 * path to it, so a lookup steps from the root to the node and keeps what it read. A complete
 * index held an entry for most nodes of the part: a long document paid for it before its first
 * page, and kept it in memory. Undefined when some id does not name its parent.
 */
export function readIndexOf(root: OoxmlElement): PartIndex | undefined {
  const readNodes = readNodesNamingParents(root);
  if (readNodes === 0) return undefined;
  const mintState = mintStates.get(root) ?? { frontier: 0 };
  mintStates.set(root, mintState);
  const index: PartIndex = {
    nodes: new Map([[root.id, root]]),
    parents: new Map(),
    mintState,
    uniqueIds: true,
    sparse: true,
    listed: new Set(),
    readNodes,
  };
  partIndexes.set(root, index);
  return index;
}

/** About how many nodes the part of `index` has. A sparse index holds only some of them. */
export function indexedPartSize(index: PartIndex): number {
  return Math.max(index.nodes.size, index.readNodes ?? 0);
}

/** Rebuilt ancestors keep their ids. Their unchanged children keep each parent
 * entry. The caller must patch replaced subtrees or drop removed subtrees
 * before it uses the new root. */
export function moveAncestorIndex(
  oldRoot: OoxmlElement,
  newRoot: OoxmlElement,
  rebuiltAncestors: readonly OoxmlElement[]
): PartIndex | undefined {
  const mintState = mintStates.get(oldRoot);
  if (mintState) mintStates.set(newRoot, mintState);
  const index = partIndexes.get(oldRoot);
  if (!index) return;
  partIndexes.delete(oldRoot);
  for (const ancestor of rebuiltAncestors) index.nodes.set(ancestor.id, ancestor);
  partIndexes.set(newRoot, index);
  mintStates.set(newRoot, index.mintState);
  return index;
}

// A single removal on a unique-id spine cannot move any descendant.
// Drop a whole w:tbl (CT_Tbl, ECMA-376 Part 1 §17.4.37) without
// resolving each cell's parent. General diffs still check for moves.
// `holderId` is the parent that lost `node`. A move puts a node in its new
// place first, and the index then names that place: such a node stays.
export function dropUniqueSubtree(index: PartIndex, node: OoxmlNode, holderId: string): void {
  const held = index.parents.size ? index.parents.get(node.id) : undefined;
  if (held === undefined ? !namesParent(node.id, holderId) : held !== holderId) return;
  index.nodes.delete(node.id);
  if (held !== undefined) index.parents.delete(node.id);
  if (node.kind === 'textValue') return;
  for (const child of node.children) dropUniqueSubtree(index, child, node.id);
}

// A retained table may contain newly emptied cells. Match the retained
// edges to the same parent and ids. Do not copy any validity assumptions
// across an insertion, duplicate, or move.
function onlyRemovals(before: OoxmlNode, after: OoxmlNode): boolean {
  if (before === after) return true;
  if (
    before.kind === 'textValue' ||
    after.kind === 'textValue' ||
    before.kind !== after.kind ||
    before.id !== after.id
  )
    return false;
  let at = 0;
  for (const child of after.children) {
    while (at < before.children.length && before.children[at]!.id !== child.id) at++;
    if (at === before.children.length || !onlyRemovals(before.children[at++]!, child)) return false;
  }
  return true;
}

// A large delete can leave thousands of unmodified cells. Index the
// remaining w:body (CT_Body, §17.2.2) children now and read the contents
// of retained w:tbl (CT_Tbl, §17.4.37) on demand. A few edits before the
// delete may have introduced ids that do not name their parent by path.
export function indexRetainedBlocks(before: OoxmlElement, root: OoxmlElement, body: OoxmlElement) {
  const index = partIndexes.get(before);
  // A bulk import can supply arbitrary ids for the whole tree. In that case
  // a complete walk is cheaper than verifying each retained path separately.
  if (!index?.uniqueIds || index.parents.size > 1024 || before.id !== root.id) return;
  if (
    body.kind !== 'body' ||
    !root.children.some((node) => node === body) ||
    !onlyRemovals(before, root)
  )
    return;
  const nodes = new Map<string, OoxmlNode>();
  nodes.set(root.id, root);
  for (const node of root.children) nodes.set(node.id, node);
  for (const node of body.children) nodes.set(node.id, node);
  const retained: PartIndex = {
    nodes,
    parents: new Map(index.parents),
    mintState: index.mintState,
    uniqueIds: true,
    sparse: true,
    listed: new Set(),
  };
  // Only keep exceptional edges we can reach from this root. A deleted
  // node must not resolve even if its parent or its old path survives.
  for (const id of retained.parents.keys()) {
    if (!nodes.has(id) && !sparseNode(retained, id)) retained.parents.delete(id);
  }
  partIndexes.set(root, retained);
}

// Read only through a current parent. A child may have moved or been
// deleted since indexing. Its former path is never proof of membership.
export function sparseNode(index: PartIndex, id: string): OoxmlNode | undefined {
  const path: string[] = [];
  let key = id;
  let node: OoxmlNode | undefined;
  while (!node && path.length < MAX_XML_DEPTH) {
    path.push(key);
    const parent = index.parents.get(key);
    if (parent !== undefined) key = parent;
    else {
      const hash = key.lastIndexOf('#');
      const dot = key.lastIndexOf('.');
      if (hash < 0 || dot <= hash) return;
      key = key.slice(0, dot);
    }
    node = index.nodes.get(key);
  }
  while (path.length) {
    if (!node || node.kind === 'textValue') return;
    const next = path.pop()!;
    const child: OoxmlNode | undefined = node.children[Number(next.slice(node.id.length + 1))];
    node = child?.id === next ? child : shiftedChild(index, node, next);
    if (!node) return;
    index.nodes.set(next, node);
  }
  return node;
}

/** Children a sparse lookup compares one by one. A wider parent gets an entry for each child. */
const SCANNED_CHILDREN = 32;

/**
 * The child `id` of `parent` when it is not at the place its id names. An edit near the start
 * of a long body moves every block after it. Each lookup would then compare its way through
 * the body, so the first one records every child. Edits keep those entries current, and an id
 * without one is absent.
 */
function shiftedChild(index: PartIndex, parent: OoxmlElement, id: string): OoxmlNode | undefined {
  const { listed } = index;
  if (!listed || parent.children.length <= SCANNED_CHILDREN)
    return parent.children.find((child) => child.id === id);
  if (!listed.has(parent.id)) {
    for (const child of parent.children)
      if (!index.nodes.has(child.id)) index.nodes.set(child.id, child);
    listed.add(parent.id);
  }
  return index.nodes.get(id);
}

/**
 * The node that still sits where its parsed id says: `…#0.1.2` is child 2 of child 1 of the
 * root. Reads one child per level and builds no index, for a reader of a few nodes in a part
 * that nothing indexed. Every step must hold the id it is read for, so a moved, removed or
 * minted node is undefined, never another node. Undefined does not prove absence.
 */
export function nodeAtParsedPath(root: OoxmlElement, id: string): OoxmlNode | undefined {
  if (!id.startsWith(root.id)) return undefined;
  let node: OoxmlNode = root;
  while (node.id !== id) {
    const from: number = node.id.length;
    if (node.kind === 'textValue' || id[from] !== '.') return undefined;
    const dot: number = id.indexOf('.', from + 1);
    const next: string = dot < 0 ? id : id.slice(0, dot);
    const child: OoxmlNode | undefined = node.children[Number(next.slice(from + 1))];
    if (child?.id !== next) return undefined;
    node = child;
  }
  return node;
}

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
  if (!index || indexedPartSize(index) < 4096 || remainingNodeBudget(restored, 128) < 0)
    return false;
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
