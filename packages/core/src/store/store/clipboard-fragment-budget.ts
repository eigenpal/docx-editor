// The size budgets of a pasted fragment, read before the merge.
//
// The merge walks the fragment many times and copies each object with every part it reaches. A
// fragment that any page can write can name one part from many objects, so its zip size says
// little about that work. One early-exit pass here counts what the merge would write.

import type { RelationshipRecord } from '../package/relationships.ts';
import type { OoxmlPackage } from '../package/ooxml-package.ts';
import type { OoxmlNode } from '../package/ooxml-tree.ts';
import { relationshipsOf } from '../package/package-edit.ts';
import { resolveInternalTarget } from '../package/opc-names.ts';
import {
  travelPartsOf,
  travelTargetKey,
  type FragmentTrust,
  type TravelPart,
} from './clipboard-travel-parts.ts';
import {
  MAX_FRAGMENT_DEPTH,
  MAX_FRAGMENT_INSERT_BLOCKS,
  MAX_FRAGMENT_NODES,
} from './tree-op-fragment.ts';

/** What the copies of a fragment's objects can add to the document. */
interface ObjectBudget {
  readonly parts: number;
  readonly nodes: number;
  readonly bytes: number;
}

const FOREIGN_OBJECTS: ObjectBudget = {
  parts: 2_048,
  nodes: MAX_FRAGMENT_NODES,
  bytes: 64 * 1024 * 1024,
};
/** The page's own copy came from a document that already holds these objects. */
const OWN_OBJECTS: ObjectBudget = {
  parts: 16_384,
  nodes: 8 * MAX_FRAGMENT_NODES,
  bytes: 512 * 1024 * 1024,
};

const RESOURCE_PART = /\/(styles|numbering|footnotes|endnotes|comments|commentsExtended)\.xml$/;

/**
 * Whether the fragment fits the budgets of `insertFragment` and of the merge: the blocks, nodes
 * and depth of its body, the nodes of the parts the merge walks (styles, numbering, notes,
 * comments), and the parts, nodes and bytes of every object copy.
 */
export function withinFragmentBudget(
  fragment: OoxmlPackage,
  trust: FragmentTrust,
  chartCells?: ReadonlyMap<RelationshipRecord, number>
): boolean {
  const doc = fragment.parts.get(fragment.mainDocumentPart);
  if (!doc || doc.root.kind !== 'document') return false;
  const body = doc.root.children.find((child) => child.kind === 'body');
  if (!body || body.kind !== 'body') return false;
  if (body.children.length > MAX_FRAGMENT_INSERT_BLOCKS) return false;

  let total = 0;
  const walk = (node: OoxmlNode, depth: number, maxDepth: number, maxNodes: number): boolean => {
    if (depth > maxDepth) return false;
    total += 1;
    if (total > maxNodes) return false;
    if (node.kind === 'textValue') return true;
    for (const child of node.children) {
      if (!walk(child, depth + 1, maxDepth, maxNodes)) return false;
    }
    return true;
  };
  for (const block of body.children) {
    if (!walk(block, 1, MAX_FRAGMENT_DEPTH, MAX_FRAGMENT_NODES)) return false;
  }
  // A styles or numbering tree is legitimately deeper than body blocks.
  const owners = [fragment.mainDocumentPart];
  for (const [name, part] of fragment.parts) {
    if (name === fragment.mainDocumentPart || !RESOURCE_PART.test(name)) continue;
    if (!walk(part.root, 1, MAX_FRAGMENT_DEPTH * 4, MAX_FRAGMENT_NODES)) return false;
    owners.push(name);
  }

  const budget = trust === 'own' ? OWN_OBJECTS : FOREIGN_OBJECTS;
  const sizes = new Map<TravelPart['content'], number>();
  let parts = 0;
  let nodes = 0;
  let bytes = 0;
  for (const owner of owners) {
    // Relationships to one object share its copy (`mergePasteResources`).
    const counted = new Set<string>();
    for (const record of relationshipsOf(fragment, owner)) {
      if (record.targetMode === 'External') continue;
      const target = resolveInternalTarget(owner, record.rawTarget);
      if (!target.ok) continue;
      const key = travelTargetKey(record.type, target.partName, chartCells?.get(record));
      if (counted.has(key)) continue;
      counted.add(key);
      for (const { content } of travelPartsOf(fragment, record, trust) ?? []) {
        parts += 1;
        if (content instanceof Uint8Array) bytes += content.byteLength;
        else {
          let size = sizes.get(content);
          if (size === undefined) {
            total = 0;
            if (!walk(content.root, 1, Infinity, budget.nodes)) return false;
            sizes.set(content, (size = total));
          }
          nodes += size;
        }
        if (parts > budget.parts || nodes > budget.nodes || bytes > budget.bytes) return false;
      }
    }
  }
  return true;
}
