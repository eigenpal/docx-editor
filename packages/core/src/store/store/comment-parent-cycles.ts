import { answersComment } from '../package/comment-lifecycle-thread.ts';

// Break reply cycles in a comment parent map, in linear time for every link shape.
//
// A w:comment (CT_Comment, ECMA-376 Part 1, 17.13.4.2) has no parent pointer. Thread links come
// from extension parts, and a file can still state a cycle (A replies to B, B replies to A).
// The review queue removes the link of each comment whose ancestor walk, in `parentOf` key
// order, enters a cycle. Earlier removals count. A walk for each comment to its thread root
// costs O(comments x depth), so a nested discussion of a few thousand replies took seconds.

/** The rank of a comment that reaches a root in the links as stated: no removal can apply. */
const REACHES_ROOT = -1;

/**
 * Remove, in `parentOf` key order, the link of each comment whose ancestor walk enters a
 * cycle in the links that remain. The result is the same as a full walk for each key.
 *
 * Each node has one parent, so each walk ends at a root or in one cycle. Removals only make
 * walks shorter, so a comment that reaches a root in the stated links keeps its link. A
 * comment that reaches a cycle still reaches it at its turn exactly when no comment after it
 * on its walk has had its turn. Such a comment had a turn: its link went away, or its walk
 * reached a root then. So a cycle member loses its link when it is the first member in key
 * order. A comment on a path into a cycle loses its link when it comes before every comment
 * after it on its walk, cycle members included. One pass gives each comment the first key
 * rank on its walk, so the work and the parent reads are linear in the number of links.
 */
export function breakParentCycles(parentOf: Map<string, string>): void {
  const rank = new Map<string, number>();
  for (const id of parentOf.keys()) rank.set(id, rank.size);
  // The lowest key rank on the walk from each settled comment, the comment included.
  const firstOnWalk = new Map<string, number>();
  const removed: string[] = [];
  const path: string[] = [];
  const pathIndex = new Map<string, number>();
  for (const start of parentOf.keys()) {
    if (firstOnWalk.has(start)) continue;
    path.length = 0;
    pathIndex.clear();
    let walk: string | undefined = start;
    let after = REACHES_ROOT;
    let tailEnd: number;
    while (true) {
      const settled = firstOnWalk.get(walk);
      if (settled !== undefined) {
        after = settled;
        tailEnd = path.length;
        break;
      }
      const cycleFrom = pathIndex.get(walk);
      if (cycleFrom !== undefined) {
        // A new cycle: path[cycleFrom..] are its members.
        let first = rank.get(path[cycleFrom]!)!;
        for (let index = cycleFrom + 1; index < path.length; index += 1) {
          first = Math.min(first, rank.get(path[index]!)!);
        }
        for (let index = cycleFrom; index < path.length; index += 1) {
          const member = path[index]!;
          firstOnWalk.set(member, first);
          if (rank.get(member) === first) removed.push(member);
        }
        after = first;
        tailEnd = cycleFrom;
        break;
      }
      const parent = parentOf.get(walk);
      if (parent === undefined) {
        // `walk` has no link, so it is a root.
        tailEnd = path.length;
        break;
      }
      pathIndex.set(walk, path.length);
      path.push(walk);
      walk = parent;
    }
    for (let index = tailEnd - 1; index >= 0; index -= 1) {
      const id = path[index]!;
      if (after === REACHES_ROOT) {
        firstOnWalk.set(id, REACHES_ROOT);
        continue;
      }
      const own = rank.get(id)!;
      if (own < after) {
        removed.push(id);
        after = own;
      }
      firstOnWalk.set(id, after);
    }
  }
  for (const id of removed) parentOf.delete(id);
}

/**
 * Add each inferred link of `inferred` to `parentOf`, in key order, unless the parent already
 * answers the child through the links in `parentOf`, earlier inferred links included. The
 * result is the same as an ancestor walk (`answersComment`) for each inferred link.
 *
 * The same w:commentRangeStart and w:commentRangeEnd positions (CT_MarkupRange,
 * ECMA-376 Part 1 §§17.13.4.4 and 17.13.4.3) can imply a reply. With unique IDs
 * that child has no stated link. It is a root, so the parent answers
 * it exactly when the parent's walk ends at the child. Each stated walk is settled once to its
 * end: a root or a cycle member. A linked root then forwards to the end of its parent's walk,
 * and later lookups shorten that path. A walk for each link cost
 * O(links x depth) when many comments on one span answered the leaf of a deep thread.
 */
export function linkInferredParents(
  parentOf: Map<string, string>,
  inferred: ReadonlyMap<string, string>
): void {
  if (!inferred.size) return;
  for (const child of inferred.keys()) {
    if (!parentOf.has(child)) continue;
    // A child with a stated link (duplicate comment ids) is not a root. Keep the full walk.
    for (const [linked, parent] of inferred) {
      if (!answersComment(parent, linked, parentOf)) parentOf.set(linked, parent);
    }
    return;
  }
  // The end of each settled stated walk: a root, or a member of the cycle that it enters.
  const statedEnd = new Map<string, string>();
  const path: string[] = [];
  const onPath = new Set<string>();
  const endOfStatedWalk = (start: string): string => {
    path.length = 0;
    onPath.clear();
    let walk = start;
    let end: string;
    while (true) {
      const settled = statedEnd.get(walk);
      if (settled !== undefined) {
        end = settled;
        break;
      }
      const parent = onPath.has(walk) ? undefined : parentOf.get(walk);
      if (parent === undefined) {
        // `walk` is a root, or it closes a cycle and so is a cycle member.
        end = walk;
        statedEnd.set(walk, end);
        break;
      }
      onPath.add(walk);
      path.push(walk);
      walk = parent;
    }
    for (const id of path) statedEnd.set(id, end);
    return end;
  };
  // A linked root forwards to the end of its parent's walk at the time of the link. Only roots
  // are linked, so a cycle member never forwards.
  const forward = new Map<string, string>();
  const currentEnd = (start: string): string => {
    let end = start;
    for (let next = forward.get(end); next !== undefined; next = forward.get(end)) end = next;
    // Shorten the forwards that this lookup followed.
    let walk = start;
    while (walk !== end) {
      const next = forward.get(walk)!;
      forward.set(walk, end);
      walk = next;
    }
    return end;
  };
  const accepted: [string, string][] = [];
  for (const [child, parent] of inferred) {
    const end = currentEnd(endOfStatedWalk(parent));
    if (end === child) continue;
    forward.set(child, end);
    accepted.push([child, parent]);
  }
  for (const [child, parent] of accepted) parentOf.set(child, parent);
}
