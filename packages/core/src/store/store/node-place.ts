// Where a node sits, so that a caller finds the node again after its id changed.
//
// A commit mints ids for the nodes it creates (`/word/document.xml#new:2`). A collaboration
// session then installs shared state, which can name those nodes by a shared id. The install
// runs in the same call as the commit, so no other edit can move the node in between: it still
// sits at the same child indexes under the nearest ancestor that kept its id.

import { parentNodeOf } from '../package/ooxml-edit.ts';
import type { OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';

/** One ancestor of a node: its id, and the index of the next step in it. */
export interface NodePlaceStep {
  readonly id: string;
  readonly childIndex: number;
}

/** Nearest ancestor first. Empty when the node is not in its part. */
export type NodePlace = readonly NodePlaceStep[];

/** Ancestors past this depth are not recorded; a real story nests far less deeply. */
const MAX_ANCESTORS = 64;

/** The place of a node in its part. */
export function nodePlaceOf(part: OoxmlPart, nodeId: string): NodePlace {
  const steps: NodePlaceStep[] = [];
  let childId = nodeId;
  while (steps.length < MAX_ANCESTORS) {
    const parent = parentNodeOf(part, childId);
    if (!parent) break;
    const childIndex = parent.children.findIndex((child) => child.id === childId);
    if (childIndex < 0) break;
    steps.push({ id: parent.id, childIndex });
    childId = parent.id;
  }
  return steps;
}

/** The node that now sits at a place, under the nearest ancestor that `find` still knows. */
export function nodeAtPlace(
  place: NodePlace,
  find: (nodeId: string) => OoxmlNode | null
): OoxmlNode | null {
  for (let depth = 0; depth < place.length; depth += 1) {
    const kept = find(place[depth]!.id);
    if (!kept) continue;
    let node: OoxmlNode | undefined = kept;
    for (let step = depth; step >= 0 && node; step -= 1)
      node = node.kind === 'textValue' ? undefined : node.children[place[step]!.childIndex];
    return node ?? null;
  }
  return null;
}
