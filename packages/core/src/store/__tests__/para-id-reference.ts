// The paragraph-identity normalization before the spine rebuild, delta validation and result
// reuse in `normalizeParagraphIdentity` (para-id.ts). It scans the whole part, rebuilds it
// in one walk, and validates the result in full. The differential tests compare the
// production function with it on generated input.
//
// w14:paraId on w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) is an MS-DOCX extension; ECMA-376
// does not define it.

import {
  validateOoxmlPart,
  type OoxmlAttribute,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import {
  chooseW14Prefix,
  conflictingW14Prefixes,
  mintedParagraphIdentityAttributes,
  mintParaId,
  paraIdOf,
  w14RootPrefix,
} from '../package/para-id.ts';

export const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
export const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';

const PATTERN = /^[0-9A-Fa-f]{8}$/;
export function referenceIsValidParaId(value: string): boolean {
  if (!PATTERN.test(value)) return false;
  const numeric = Number.parseInt(value, 16);
  return numeric !== 0 && numeric < 0x80000000;
}

export function freezeElement(element: OoxmlElement): OoxmlElement {
  Object.freeze(element.attributes);
  Object.freeze(element.namespaceBindings);
  Object.freeze(element.children);
  return Object.freeze(element);
}

/** The algorithm before this change, with its full walks. */
export function referenceNormalize(part: OoxmlPart): OoxmlPart {
  const seen = new Set<string>();
  const toMint: OoxmlElement[] = [];
  let keptAny = false;
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.namespaceUri === W && node.localName === 'p') {
      const value = paraIdOf(node);
      const canonical =
        value !== null && referenceIsValidParaId(value) ? value.toUpperCase() : null;
      if (canonical !== null && !seen.has(canonical)) {
        seen.add(canonical);
        keptAny = true;
      } else toMint.push(node);
    }
    for (const child of node.children) visit(child);
  };
  visit(part.root);
  const conflicting = conflictingW14Prefixes(part.root);
  const rootPrefix = w14RootPrefix(part.root);
  if (toMint.length === 0 && !(keptAny && rootPrefix === null)) return part;
  const prefix =
    rootPrefix !== null && !conflicting.has(rootPrefix) ? rootPrefix : chooseW14Prefix(conflicting);
  const needsRootBinding = !part.root.namespaceBindings.some(
    (binding) => binding.prefix === prefix && binding.namespaceUri === W14
  );
  let nextMint = 0;
  const rebuild = (node: OoxmlNode): OoxmlNode => {
    if (node.kind === 'textValue' || nextMint === toMint.length) return node;
    let attributes: readonly OoxmlAttribute[] | undefined;
    if (node === toMint[nextMint]) {
      nextMint++;
      const minted = mintParaId(node.id, seen);
      seen.add(minted);
      attributes = [
        ...mintedParagraphIdentityAttributes(prefix, minted),
        ...node.attributes.filter(
          (attribute) =>
            !(
              attribute.namespaceUri === W14 &&
              (attribute.localName === 'paraId' || attribute.localName === 'textId')
            )
        ),
      ];
    }
    let children: OoxmlNode[] | null = null;
    for (let index = 0; index < node.children.length && nextMint < toMint.length; index++) {
      const child = node.children[index]!;
      const next = rebuild(child);
      if (next !== child) {
        children ??= node.children.slice();
        children[index] = next;
      }
    }
    if (!attributes && !children) return node;
    return freezeElement({
      ...node,
      ...(children ? { children } : {}),
      ...(attributes ? { attributes } : {}),
    } as OoxmlElement);
  };
  let root = rebuild(part.root) as OoxmlElement;
  if (needsRootBinding) {
    const bindings = [...root.namespaceBindings, { prefix, namespaceUri: W14 }];
    const ignorable = root.attributes.find(
      (attribute) => attribute.namespaceUri === MC && attribute.localName === 'Ignorable'
    );
    let attributes: readonly OoxmlAttribute[] = root.attributes;
    if (ignorable && !ignorable.value.trim().split(/\s+/).includes(prefix)) {
      attributes = root.attributes.map((attribute) =>
        attribute === ignorable
          ? ({
              ...attribute,
              value: [ignorable.value.trim(), prefix].filter(Boolean).join(' '),
            } as OoxmlAttribute)
          : attribute
      );
    }
    root = freezeElement({ ...root, namespaceBindings: bindings, attributes } as OoxmlElement);
  }
  const normalized: OoxmlPart = Object.freeze({ ...part, root });
  return validateOoxmlPart(normalized).ok ? normalized : part;
}

/** A small deterministic generator (mulberry32). */
export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
