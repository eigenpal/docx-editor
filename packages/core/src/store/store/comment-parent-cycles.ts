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
