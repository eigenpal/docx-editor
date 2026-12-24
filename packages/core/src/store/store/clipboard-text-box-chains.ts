// Linked text boxes on the clipboard.
//
// A chain of text boxes names its story by number: `wps:txbx/@id` on the box that holds the
// text, and `wps:linkedTxbx/@id` on each box that continues it. The number is unique in a
// document, so a pasted chain takes fresh numbers. A box that continues a story which did not
// travel becomes an empty text box of its own.

import type { OoxmlPackage } from '../package/ooxml-package.ts';
import { VML, attribute } from '../package/legacy-vml-values.ts';
import { WPS_NAMESPACE_URI } from '../package/ooxml-drawing-rules.ts';
import { WML_NAMESPACE_URI, type OoxmlElement, type OoxmlNode } from '../package/ooxml-tree.ts';
import { actorStripe, resolveAllocationActor } from '../package/actor-scoped-ids.ts';
import { walkAll } from './clipboard-fragment-defaults.ts';
import { attributeValueOf } from './tree-op-nodes.ts';
import { withRewrittenAttribute } from './clipboard-fragment-identifiers.ts';

/** `xsd:unsignedShort`, the type of both numbers. */
const MAX_CHAIN_ID = 65_535;

const isBox = (node: OoxmlNode, name: 'txbx' | 'linkedTxbx'): boolean =>
  node.kind !== 'textValue' && node.namespaceUri === WPS_NAMESPACE_URI && node.localName === name;

// wps:txbx (CT_TextboxInfo, ECMA-376 Part 1 §20.4.2.37) and wps:linkedTxbx
// (CT_LinkedTextboxInformation, §20.4.2.34) use a document-wide unsigned short.
// Compare the number, so a link to "03" still identifies the box numbered "3".
function storyId(node: OoxmlElement): string | undefined {
  const raw = attributeValueOf(node, 'id', '');
  if (raw === undefined) return undefined;
  const value = raw.trim();
  const number = Number(value);
  return /^\+?\d+$/.test(value) && number <= MAX_CHAIN_ID ? String(number) : raw;
}

function chainIdsIn(nodes: readonly OoxmlNode[], ...names: ('txbx' | 'linkedTxbx')[]): Set<string> {
  const ids = new Set<string>();
  walkAll(nodes, (node) => {
    if (!names.some((name) => isBox(node, name))) return;
    const id = storyId(node as OoxmlElement);
    if (id !== undefined) ids.add(id);
  });
  return ids;
}

/** An empty text box in place of the box `node`, which continued a story that is not here. */
function emptyBox(node: OoxmlElement): OoxmlElement {
  const wml = (localName: string, kind: string, children: readonly OoxmlNode[]): OoxmlElement =>
    ({
      id: `${node.id}:${localName}`,
      kind,
      namespaceUri: WML_NAMESPACE_URI,
      localName,
      prefix: 'w',
      namespaceBindings: [{ prefix: 'w', namespaceUri: WML_NAMESPACE_URI }],
      attributes: [],
      children,
    }) as unknown as OoxmlElement;
  return {
    ...node,
    localName: 'txbx',
    attributes: [],
    children: [wml('txbxContent', 'generic', [wml('p', 'paragraph', [])])],
  } as OoxmlElement;
}

const NEXT_BOX = /mso-next-textbox\s*:\s*#([^;]*);?/i;

/**
 * `blocks` without the legacy links that lead out of them. A VML box names the next one by shape
 * id (`mso-next-textbox:#id` in the style of `v:textbox`). A paste renumbers the numbered ids
 * (`clipboard-fragment-identifiers.ts`). Any other id could name a box of the target.
 */
function withoutOutsideLinks(blocks: readonly OoxmlNode[]): readonly OoxmlNode[] {
  const shapes = new Set<string>();
  let linked = false;
  walkAll(blocks, (node) => {
    if (node.kind === 'textValue' || node.namespaceUri !== VML) return;
    const element = node as OoxmlElement;
    const id = attribute(element, 'id');
    if (id !== undefined && /^_x0000_[a-z]\d+$/i.test(id)) shapes.add(id);
    if (element.localName === 'textbox')
      linked ||= NEXT_BOX.test(attribute(element, 'style') ?? '');
  });
  if (!linked) return blocks;
  const walk = (node: OoxmlNode): OoxmlNode => {
    if (node.kind === 'textValue') return node;
    const style = node.namespaceUri === VML ? attribute(node, 'style') : undefined;
    const next = style?.match(NEXT_BOX)?.[1]?.trim();
    const own =
      node.localName === 'textbox' && next !== undefined && !shapes.has(next)
        ? withRewrittenAttribute(node, '', 'style', style!.replace(NEXT_BOX, ''))
        : node;
    const children = own.children.map(walk);
    return own === node && children.every((child, index) => child === node.children[index])
      ? node
      : ({ ...own, children } as OoxmlElement);
  };
  return blocks.map(walk);
}

/** `pasted` with text box chains that share no number with `target`. */
export function withFreshTextBoxChains(
  pasted: readonly OoxmlNode[],
  target: OoxmlPackage
): readonly OoxmlNode[] | null {
  const blocks = withoutOutsideLinks(pasted);
  if (chainIdsIn(blocks, 'txbx', 'linkedTxbx').size === 0) return blocks;
  const heads = chainIdsIn(blocks, 'txbx');
  const taken = new Set<string>();
  // A continuation without its head becomes an empty box and needs no ID.
  if (heads.size > 0) {
    for (const part of target.parts.values()) {
      for (const id of chainIdsIn([part.root], 'txbx', 'linkedTxbx')) taken.add(id);
    }
  }
  const fresh = new Map<string, string>();
  // Two people who paste from one document start at different numbers.
  const actor = resolveAllocationActor();
  let next = actor === undefined ? 1 : (actorStripe(actor) % MAX_CHAIN_ID) + 1;
  for (const id of heads) {
    let tries = 0;
    while (taken.has(String(next))) {
      if (++tries === MAX_CHAIN_ID) return null;
      next = next >= MAX_CHAIN_ID ? 1 : next + 1;
    }
    taken.add(String(next));
    fresh.set(id, String(next));
  }
  const walk = (node: OoxmlNode): OoxmlNode => {
    if (node.kind === 'textValue') return node;
    let own: OoxmlElement = node;
    if (isBox(node, 'txbx') || isBox(node, 'linkedTxbx')) {
      const id = storyId(node);
      const mapped = id === undefined ? undefined : fresh.get(id);
      if (mapped !== undefined) own = withRewrittenAttribute(node, '', 'id', mapped);
      else if (isBox(node, 'linkedTxbx')) return emptyBox(node);
    }
    const children = own.children.map(walk);
    return own === node && children.every((child, index) => child === node.children[index])
      ? node
      : ({ ...own, children } as OoxmlElement);
  };
  return blocks.map(walk);
}
