// A node id names one element for the life of a part.
//
// An edit can build new nodes and give one of them the id of a node it removes: a rewrite of a
// simple field (`w:fldSimple`, ECMA-376 Part 1 §17.16.19, `CT_SimpleField`) into its complex
// form can give the field's id to the begin `w:fldChar` (§17.16.18, `CT_FldChar`) inside a new
// run. The tree then holds a different element, in a different place, under the old identity.
// Every reader that follows a node by id (the collaboration journal, its peers' views, selection
// anchors) reads that as the old node moved and renamed, and a peer cannot apply that shape:
// the edit was rolled back on every replica, or one live peer never showed it.
//
// So an introduced node that reuses a known id for a different element under a different parent
// gets a fresh id here, before the edit commits. A known id is one the part holds, or, while a
// collaboration journal is captured, one an earlier edit of the same transaction removed. A rename in place (same parent, as a rejected
// deletion turns `w:delText` into `w:t`) and a move (same element, as a join moves runs) keep
// their ids.

import type { OoxmlNode } from './ooxml-tree.ts';

/** The nodes the transaction held before this edit, read through the part's index. */
export interface PreEditLookup {
  /** Existing children of the same parent, only for a part with unique ids. */
  readonly kept?: ReadonlySet<OoxmlNode>;
  /** The node that held `id` before this edit, and the id of its parent (null for a root). */
  readonly known: (
    id: string
  ) => { readonly node: OoxmlNode; readonly parentId: string | null } | null;
  /** A fresh-id allocator for the part, made only when a node needs one. */
  readonly allocator: () => () => string;
}

function sameElement(previous: OoxmlNode, next: OoxmlNode): boolean {
  if (previous.kind === 'textValue' || next.kind === 'textValue') {
    return previous.kind === next.kind;
  }
  return (
    previous.kind === next.kind &&
    previous.namespaceUri === next.namespaceUri &&
    previous.localName === next.localName
  );
}

/**
 * The introduced subtrees, with a fresh id on every node that reuses a pre-edit id for a
 * different element under a different parent. Returns the same array when nothing changes.
 *
 * `parentId` is the id of the node that will hold `introduced`. A node kept by identity is not
 * entered: it is the pre-edit node itself.
 *
 * This runs for every edit primitive, also outside a collaboration session. A command that
 * removes a node and puts a different element with the same id under another parent gets a
 * fresh id for that element, even when it reuses the id on purpose. To keep an id, keep the
 * node by identity, move the same element, or rename it in place under the same parent.
 */
export function renewReassignedIds(
  introduced: readonly OoxmlNode[],
  parentId: string | null,
  lookup: PreEditLookup
): readonly OoxmlNode[] {
  let allocate: (() => string) | null = null;
  const fresh = (): string => (allocate ??= lookup.allocator())();
  const visit = (node: OoxmlNode, holder: string | null): OoxmlNode => {
    const known = lookup.known(node.id);
    if (known?.node === node) return node;
    const reassigned =
      known !== null && !sameElement(known.node, node) && known.parentId !== holder;
    const id = reassigned ? fresh() : node.id;
    if (node.kind === 'textValue') return reassigned ? ({ ...node, id } as OoxmlNode) : node;
    let changed = reassigned;
    const children = node.children.map((child) => {
      const next = visit(child, id);
      if (next !== child) changed = true;
      return next;
    });
    return changed ? (Object.freeze({ ...node, id, children }) as OoxmlNode) : node;
  };
  // Joining two w:p elements (CT_P, §17.3.1.22) can replace a
  // w:body child list (CT_Body, §17.2.2) with thousands of identical
  // siblings. A retained child already has this id under this parent.
  let result: OoxmlNode[] | undefined;
  for (let i = 0; i < introduced.length; i++) {
    const node = introduced[i]!;
    if (lookup.kept?.has(node)) continue;
    const next = visit(node, parentId);
    if (next !== node) (result ??= introduced.slice())[i] = next;
  }
  return result ?? introduced;
}
