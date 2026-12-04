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
  chooseW14Prefix,
  conflictingW14Prefixes,
  isValidParaId,
  mintedParagraphIdentityAttributes,
  mintParaId,
  paraIdOf,
  usedParaIds,
  w14PrefixInScopeAt,
} from './para-id.ts';
import { namespaceBindingsAt } from './wml-namespace.ts';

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
 * same value. When no prefix names w14 at every depth of the note, the note declares one.
 */
export function withNoteParagraphIds(note: OoxmlNode, host: OoxmlPart, seed: string): OoxmlNode {
  if (note.kind === 'textValue') return note;
  const prefix = mintingPrefix(note, host);
  const used = new Set(usedParaIds(host.root));
  const scopedSeed = actorScopedSeed(seed);
  let counter = 0;

  const visit = (node: OoxmlNode): OoxmlNode => {
    if (node.kind === 'textValue') return node;
    let attributes = node.attributes;
    if (node.namespaceUri === WML_NAMESPACE_URI && node.localName === 'p') {
      const paraId = node.attributes.find(
        (attribute) =>
          attribute.namespaceUri === W14_NAMESPACE_URI && attribute.localName === 'paraId'
      );
      const value = paraIdOf(node);
      const kept = value !== null && isValidParaId(value) ? value.toUpperCase() : null;
      if (kept !== null && !used.has(kept)) {
        used.add(kept);
        // Producers write both ids; a kept `paraId` without its `textId` gets one.
        const hasTextId = node.attributes.some(
          (attribute) =>
            attribute.namespaceUri === W14_NAMESPACE_URI && attribute.localName === 'textId'
        );
        if (!hasTextId && paraId) {
          attributes = [
            ...node.attributes,
            mintedParagraphIdentityAttributes(paraId.prefix ?? prefix, kept)[1]!,
          ];
        }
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
    const children = node.children.map(visit);
    const changed = children.some((child, index) => child !== node.children[index]);
    if (attributes === node.attributes && !changed) return node;
    return { ...node, attributes, children } as OoxmlElement;
  };

  return bindMissingPrefixes(visit(note), namespaceBindingsAt(host, host.root));
}

/**
 * The prefix the minted ids use: the w14 prefix of the host root when nothing rebinds it,
 * else the first alias that neither the host root nor any element of the note binds to
 * another namespace. A copied note can rebind `w14` to a foreign namespace on an inner
 * element; an alias outside that set names w14 at every depth, so every paragraph gets ids.
 */
function mintingPrefix(note: OoxmlElement, host: OoxmlPart): string {
  const conflicting = new Set(conflictingW14Prefixes(note));
  for (const binding of host.root.namespaceBindings) {
    if (binding.namespaceUri !== W14_NAMESPACE_URI) conflicting.add(binding.prefix);
  }
  const hostPrefix = w14PrefixInScopeAt(host, host.root);
  return hostPrefix !== null && !conflicting.has(hostPrefix)
    ? hostPrefix
    : chooseW14Prefix(conflicting);
}
