// Walks and rewrites of a clipboard selection that give up their turn.
//
// A large copy builds its fragment in short tasks (`clipboard-copy-payload.ts`). The caller
// checks its time budget only when a step yields, so a pass over the selection must yield
// inside the pass. One block is not a safe unit: a `w:tbl` (CT_Tbl, ECMA-376 Part 1 §17.4.37)
// or a block `w:sdt` (CT_SdtBlock, §17.5.2.29) can hold every selected paragraph, and so can
// one cell. The passes here count nodes instead, at every depth. They keep their own stack, so
// the nesting of the content does not deepen the call stack.

import type { OoxmlElement, OoxmlNode } from '../package/ooxml-tree.ts';

/** Nodes that a pass visits between yields. */
export const CLIPBOARD_WALK_NODES = 2048;

/** The nodes visited since the last yield. Passes over many small lists share one. */
export interface WalkBudget {
  visited: number;
}

/** Run `steps` to its end in one call. */
export function completeClipboardSteps<T>(steps: Generator<void, T>): T {
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}

/** Count one unit of work, and yield when the budget is spent. */
export function* spendWalkBudget(budget: WalkBudget): Generator<void, void> {
  budget.visited += 1;
  if (budget.visited < CLIPBOARD_WALK_NODES) return;
  budget.visited = 0;
  yield;
}

/**
 * Visit `nodes` and their descendants in document order, yielding between groups of nodes.
 * `depth` is 0 for `nodes` themselves. A visitor that answers `skip` passes over the
 * descendants of that node; `stop` ends the walk.
 */
export function* walkNodesSteps(
  nodes: readonly OoxmlNode[],
  visit: (node: OoxmlNode, depth: number) => 'skip' | 'stop' | void,
  budget: WalkBudget = { visited: 0 }
): Generator<void, void> {
  const lists: (readonly OoxmlNode[])[] = [nodes];
  const positions: number[] = [0];
  while (lists.length > 0) {
    const depth = lists.length - 1;
    const list = lists[depth]!;
    const position = positions[depth]!;
    if (position === list.length) {
      lists.pop();
      positions.pop();
      continue;
    }
    positions[depth] = position + 1;
    const node = list[position]!;
    const answer = visit(node, depth);
    if (answer === 'stop') return;
    if (answer !== 'skip' && node.kind !== 'textValue') {
      lists.push(node.children);
      positions.push(0);
    }
    budget.visited += 1;
    if (budget.visited >= CLIPBOARD_WALK_NODES) {
      budget.visited = 0;
      yield;
    }
  }
}

/**
 * What a rewrite does with one element, before its children: null drops it, undefined keeps it
 * and everything under it, and an element (the same one, or a copy with other attributes)
 * goes on to its children.
 */
export type NodeRewrite = (node: OoxmlElement) => OoxmlElement | null | undefined;

interface RewriteFrame {
  /** The element whose children are rewritten, or null for the list of roots. */
  readonly owner: OoxmlElement | null;
  readonly children: readonly OoxmlNode[];
  position: number;
  /** The new children, from the first difference on. */
  changed: (OoxmlNode | null)[] | undefined;
}

function settle(frame: RewriteFrame, result: OoxmlNode | null): void {
  if (result !== frame.children[frame.position])
    frame.changed ??= frame.children.slice(0, frame.position);
  if (frame.changed && (result !== null || frame.owner === null)) frame.changed.push(result);
  frame.position += 1;
}

/**
 * Rewrite each of `nodes` with `rewrite`, yielding between groups of nodes. The answer has one
 * entry for each node, null where it dropped. Unchanged content is shared: a node with no
 * change is the same object, and a list with no change is `nodes` itself.
 */
export function* rewriteNodesSteps(
  nodes: readonly OoxmlNode[],
  rewrite: NodeRewrite,
  budget: WalkBudget = { visited: 0 }
): Generator<void, readonly (OoxmlNode | null)[]> {
  const root: RewriteFrame = { owner: null, children: nodes, position: 0, changed: undefined };
  const frames: RewriteFrame[] = [root];
  while (frames.length > 0) {
    const frame = frames[frames.length - 1]!;
    if (frame.position === frame.children.length) {
      frames.pop();
      const parent = frames[frames.length - 1];
      if (parent)
        settle(
          parent,
          frame.changed
            ? ({ ...frame.owner!, children: frame.changed } as OoxmlElement)
            : frame.owner!
        );
      continue;
    }
    const node = frame.children[frame.position]!;
    const own = node.kind === 'textValue' ? undefined : rewrite(node);
    if (own === undefined) settle(frame, node);
    else if (own === null) settle(frame, null);
    else frames.push({ owner: own, children: own.children, position: 0, changed: undefined });
    budget.visited += 1;
    if (budget.visited >= CLIPBOARD_WALK_NODES) {
      budget.visited = 0;
      yield;
    }
  }
  return root.changed ?? nodes;
}

/** {@link rewriteNodesSteps} without the nodes that dropped. */
export function* rewriteBlocksSteps(
  blocks: readonly OoxmlNode[],
  rewrite: NodeRewrite
): Generator<void, readonly OoxmlNode[]> {
  const rewritten = yield* rewriteNodesSteps(blocks, rewrite);
  return rewritten.includes(null)
    ? rewritten.filter((block): block is OoxmlNode => block !== null)
    : (rewritten as readonly OoxmlNode[]);
}
