// `w14:paraId` / `w14:textId` on the paragraphs of a note that a lifecycle op adds to a notes
// part (`w:footnote` / `w:endnote` CT_FtnEdn, ECMA-376 Part 1 §17.11.10 / §17.11.2, in
// `w:footnotes` CT_Footnotes §17.11.15 or `w:endnotes` CT_Endnotes §17.11.8).
//
// The ids go on the note BEFORE it is inserted, so the insert primitive records them and they
// travel with the op to every collaboration replica. A story store mints ids for a part that
// lacks them when it opens, but that mint is local: it records no journal effect. Each replica
// then minted its own value for the new note, or none, from node ids that differ between
// replicas. The ids are an extension outside ECMA-376, see `para-id.ts`.

import { actorScopedSeed } from './actor-scoped-ids.ts';
import { bindMissingPrefixes } from './edit-namespace-scope.ts';
import { W14_NAMESPACE_URI, WML_NAMESPACE_URI } from './ooxml-shared.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from './ooxml-tree.ts';
import {
  isValidParaId,
  mintedParagraphIdentityAttributes,
  mintParaId,
  paraIdOf,
  usedParaIds,
  w14PrefixInScopeAt,
} from './para-id.ts';
import { namespaceBindingsAt } from './wml-namespace.ts';

const DEFAULT_PREFIX = 'w14';

function isIdentityAttribute(attribute: { namespaceUri: string; localName: string }): boolean {
  return (
    attribute.namespaceUri === W14_NAMESPACE_URI &&
    (attribute.localName === 'paraId' || attribute.localName === 'textId')
  );
}

/**
 * `note` with a `w14:paraId` and `w14:textId` on each of its paragraphs, ready to append to
 * the root of `host`.
 *
 * A paragraph keeps a valid id that `host` does not use yet, as a converted note keeps the
 * ids it had. Any other paragraph gets a deterministic id, seeded by `seed` and the
 * transaction's actor, so two participants who add a note at the same time do not mint the
 * same value. When the host root declares no w14 prefix, the note declares one itself.
 */
export function withNoteParagraphIds(note: OoxmlNode, host: OoxmlPart, seed: string): OoxmlNode {
  if (note.kind === 'textValue') return note;
  const prefix = w14PrefixInScopeAt(host, host.root) ?? DEFAULT_PREFIX;
  const used = new Set(usedParaIds(host.root));
  const scopedSeed = actorScopedSeed(seed);
  let counter = 0;

  const visit = (node: OoxmlNode, shadowed: boolean): OoxmlNode => {
    if (node.kind === 'textValue') return node;
    // A copied subtree can rebind the prefix to another namespace. Inside it the prefix no
    // longer names w14, so a paragraph there keeps its attributes as they are.
    const hidden =
      shadowed ||
      node.namespaceBindings.some(
        (binding) => binding.prefix === prefix && binding.namespaceUri !== W14_NAMESPACE_URI
      );
    let attributes = node.attributes;
    if (!hidden && node.namespaceUri === WML_NAMESPACE_URI && node.localName === 'p') {
      const value = paraIdOf(node);
      const kept = value !== null && isValidParaId(value) ? value.toUpperCase() : null;
      if (kept !== null && !used.has(kept)) {
        used.add(kept);
      } else {
        const minted = mintParaId(`${scopedSeed}:${counter}`, used);
        counter += 1;
        used.add(minted);
        attributes = [
          ...mintedParagraphIdentityAttributes(prefix, minted),
          ...node.attributes.filter((attribute) => !isIdentityAttribute(attribute)),
        ];
      }
    }
    const children = node.children.map((child) => visit(child, hidden));
    const changed = children.some((child, index) => child !== node.children[index]);
    if (attributes === node.attributes && !changed) return node;
    return { ...node, attributes, children } as OoxmlElement;
  };

  return bindMissingPrefixes(visit(note, false), namespaceBindingsAt(host, host.root));
}
