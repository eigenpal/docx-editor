// The empty paragraph a removal leaves where a container must keep one.
//
// A table cell holds at least one block-level element, or the document is corrupt
// (`tc`, CT_Tc, §17.4.65), and the cell ends with a paragraph (`ooxml-story-end-repair.ts`).
// A header or footer (CT_HdrFtr) and a footnote or endnote (CT_FtnEdn) also hold at least one
// block-level element. A body, a text box, and a comment need a paragraph for the caret.
//
// A removal that takes the last block of such a container, possibly from inside block-level
// wrappers (`sdt`, §17.5.2.29, and its `sdtContent`, §17.5.2.34), leaves an empty paragraph in
// its place.

import type {
  OoxmlAttribute,
  OoxmlElement,
  OoxmlParagraphNode,
  OoxmlPart,
} from '../package/ooxml-tree.ts';
import { WML_NAMESPACE_URI } from '../package/ooxml-shared.ts';
import { wmlFreshNamespaceContextAt } from '../package/wml-namespace.ts';
import {
  mintParaId,
  mintedParagraphIdentityAttributes,
  usedParaIds,
  w14PrefixInScopeAt,
} from '../package/para-id.ts';
import { actorScopedSeed } from '../package/actor-scoped-ids.ts';
import { isWmlNamed, storyBlocksEnd } from '../package/ooxml-story-end-repair.ts';

/** Block wrappers a removal can sit in without leaving its container's block sequence. */
const WRAPPERS: ReadonlySet<string> = new Set(['sdt', 'sdtContent', 'customXml']);

/** Containers that must keep a block once a removal empties them. */
const CONTAINERS: ReadonlySet<string> = new Set([
  'tc',
  'body',
  'hdr',
  'ftr',
  'footnote',
  'endnote',
  'txbxContent',
  'comment',
]);

/** Wrapper nesting the walk follows: as deep as content controls are read. */
const MAX_WRAPPER_DEPTH = 64;

/**
 * An empty paragraph to insert into `part`, spelled with the WordprocessingML prefix and the
 * `w14` paragraph identity in scope at `anchor`. `seed` keeps the minted `w14:paraId` the
 * same on every participant that applies the same operation.
 */
export function emptyRequiredParagraph(
  part: OoxmlPart,
  anchor: OoxmlElement,
  nextId: () => string,
  seed: string
): OoxmlParagraphNode {
  const wml = wmlFreshNamespaceContextAt(part, anchor);
  const identity: OoxmlAttribute[] = [];
  const w14Prefix = w14PrefixInScopeAt(part, anchor);
  if (w14Prefix !== null) {
    const paraIdValue = mintParaId(actorScopedSeed(seed), usedParaIds(part.root));
    identity.push(...mintedParagraphIdentityAttributes(w14Prefix, paraIdValue));
  }
  return {
    id: nextId(),
    kind: 'paragraph',
    namespaceUri: WML_NAMESPACE_URI,
    localName: 'p',
    ...(wml.elementPrefix === undefined ? {} : { prefix: wml.elementPrefix }),
    namespaceBindings: [],
    attributes: identity,
    children: [],
  } as OoxmlParagraphNode;
}

/**
 * Whether removing the node `nodeIds` leaves its container without the paragraph it must keep.
 * With several ids, the container is the last one's, and the others are taken as gone too: a
 * batch that removes two controls of one cell plans the paragraph with the second.
 *
 * The walk goes up through block wrappers to the first container. Any container is left wanting
 * when no block remains in it; a table cell also when its last block becomes a table. Other
 * stories that end with a table after the removal are refused by `removalEndsStoryWithTable`.
 */
export function removalLeavesContainerWithoutParagraph(
  nodeIds: string | ReadonlySet<string>,
  parentOf: (id: string) => OoxmlElement | null
): boolean {
  return wantingContainer(nodeIds, parentOf) !== null;
}

/** Whether the container `removalLeavesContainerWithoutParagraph` finds wanting is a table cell. */
export function removalLeavesCellWithoutParagraph(
  nodeId: string,
  parentOf: (id: string) => OoxmlElement | null
): boolean {
  const container = wantingContainer(nodeId, parentOf);
  return container !== null && isWmlNamed(container, 'tc');
}

/** The container a removal leaves without its paragraph, or null. */
function wantingContainer(
  nodeIds: string | ReadonlySet<string>,
  parentOf: (id: string) => OoxmlElement | null
): OoxmlElement | null {
  const removed: ReadonlySet<string> = typeof nodeIds === 'string' ? new Set([nodeIds]) : nodeIds;
  const last = [...removed].at(-1);
  let parent = last === undefined ? null : parentOf(last);
  for (let step = 0; parent && step <= MAX_WRAPPER_DEPTH; step += 1) {
    if (parent.namespaceUri !== WML_NAMESPACE_URI) return null;
    if (CONTAINERS.has(parent.localName)) {
      const blocks = storyBlocksEnd(parent.children, removed);
      const wanting = blocks === 'none' || (blocks === 'table' && isWmlNamed(parent, 'tc'));
      return wanting ? parent : null;
    }
    if (!WRAPPERS.has(parent.localName)) return null;
    parent = parentOf(parent.id);
  }
  return null;
}
