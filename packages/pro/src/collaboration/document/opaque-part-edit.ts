/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A journal's effects on one part kept as one value, applied to that part's tree.
 *
 * The part's value is written whole after an edit (`document-opaque-journal.ts`). Reading it
 * from the editor's store at publication would take that store's newest state, which can hold
 * a later edit, so two queued edits would store the second one's part under the first one's
 * undo step. The journal itself carries the state after its edit: its effects applied to the
 * part as the room holds it give exactly that state. Nothing here reads the editor.
 */
import type { CanonicalPrimitiveEffect } from '@docx-editor.dev/core/collaboration/replication';
import {
  readOoxmlPart,
  serializeOoxmlPart,
  type OoxmlAttribute,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import { rejectDangerousKey, type DocumentLimits, type LimitCode } from './limits.ts';

const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace';
const WML_NAMESPACE = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

interface Attribute {
  readonly namespaceUri: string;
  readonly localName: string;
  readonly prefix?: string;
  readonly value: string;
}

interface ElementModel {
  readonly text: false;
  kind: string;
  namespaceUri: string;
  localName: string;
  prefix?: string;
  readonly attributes: Map<string, Attribute>;
  readonly bindings: Map<string, string>;
  children: string[];
}

interface TextModel {
  readonly text: true;
  value: string;
}

type Model = ElementModel | TextModel;

const attributeKey = (namespaceUri: string, localName: string) =>
  `${namespaceUri}\u0000${localName}`;

/** The mutable model of a tree, by node ID. */
function modelOf(root: OoxmlNode | null, nodes: Map<string, Model>): void {
  const stack: OoxmlNode[] = root ? [root] : [];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.kind === 'textValue') {
      nodes.set(node.id, { text: true, value: node.value });
      continue;
    }
    nodes.set(node.id, {
      text: false,
      kind: node.kind,
      namespaceUri: node.namespaceUri,
      localName: node.localName,
      ...(node.prefix !== undefined ? { prefix: node.prefix } : {}),
      attributes: new Map(
        node.attributes.map((attribute) => [
          attributeKey(attribute.namespaceUri, attribute.localName),
          attribute,
        ])
      ),
      bindings: new Map(
        node.namespaceBindings.map((binding) => [binding.prefix, binding.namespaceUri])
      ),
      children: node.children.map((child) => child.id),
    });
    stack.push(...node.children);
  }
}

type Failure = { readonly ok: false; readonly code: LimitCode; readonly detail?: string };
const fail = (code: LimitCode, detail?: string): Failure => ({ ok: false, code, detail });

/** Apply one effect to the model, or answer why it cannot apply. */
function apply(effect: CanonicalPrimitiveEffect, nodes: Map<string, Model>): Failure | null {
  const element = (id: string): ElementModel | null => {
    const node = nodes.get(id);
    return node && !node.text ? node : null;
  };
  switch (effect.kind) {
    case 'putNode': {
      const { descriptor } = effect;
      if (rejectDangerousKey(descriptor.logicalId)) return fail('prototype-key');
      if (descriptor.kind === 'textValue') {
        const known = nodes.get(descriptor.logicalId);
        if (!known?.text) nodes.set(descriptor.logicalId, { text: true, value: '' });
        return null;
      }
      const known = element(descriptor.logicalId);
      if (known) {
        known.kind = descriptor.kind;
        known.namespaceUri = descriptor.qname.namespaceUri;
        known.localName = descriptor.qname.localName;
        known.prefix = descriptor.qname.prefix;
        return null;
      }
      nodes.set(descriptor.logicalId, {
        text: false,
        kind: descriptor.kind,
        namespaceUri: descriptor.qname.namespaceUri,
        localName: descriptor.qname.localName,
        ...(descriptor.qname.prefix !== undefined ? { prefix: descriptor.qname.prefix } : {}),
        attributes: new Map(),
        bindings: new Map(),
        children: [],
      });
      return null;
    }
    case 'spliceText': {
      const node = nodes.get(effect.logicalId);
      if (!node?.text) return fail('unknown-logical-id', effect.logicalId);
      const { utf16Start: start, deleteCount } = effect;
      if (start < 0 || deleteCount < 0 || start + deleteCount > node.value.length) {
        return fail('invalid-bound', effect.logicalId);
      }
      node.value =
        node.value.slice(0, start) + effect.insert + node.value.slice(start + deleteCount);
      return null;
    }
    case 'setAttribute': {
      const node = element(effect.logicalId);
      if (!node) return fail('unknown-logical-id', effect.logicalId);
      const key = attributeKey(effect.qname.namespaceUri, effect.qname.localName);
      if (effect.value === null) node.attributes.delete(key);
      else node.attributes.set(key, { ...effect.qname, value: effect.value });
      return null;
    }
    case 'setNamespaceBinding': {
      const node = element(effect.logicalId);
      if (!node) return fail('unknown-logical-id', effect.logicalId);
      if (effect.uri === null) node.bindings.delete(effect.prefix);
      else node.bindings.set(effect.prefix, effect.uri);
      return null;
    }
    case 'spliceChildren': {
      const parent = element(effect.parentLogicalId);
      if (!parent) return fail('unknown-logical-id', effect.parentLogicalId);
      if (effect.start < 0 || effect.start + effect.deleteCount > parent.children.length) {
        return fail('invalid-bound', effect.parentLogicalId);
      }
      for (const id of effect.childLogicalIds) {
        if (!nodes.has(id)) return fail('unknown-logical-id', id);
      }
      parent.children.splice(effect.start, effect.deleteCount, ...effect.childLogicalIds);
      return null;
    }
    case 'moveNode': {
      const destination = element(effect.destinationParentLogicalId);
      if (!destination || !nodes.has(effect.logicalId)) {
        return fail('unknown-logical-id', effect.logicalId);
      }
      for (const node of nodes.values()) {
        if (!node.text) node.children = node.children.filter((id) => id !== effect.logicalId);
      }
      const at = Math.min(effect.destinationIndex, destination.children.length);
      destination.children.splice(at, 0, effect.logicalId);
      return null;
    }
    default:
      return null;
  }
}

function attributeOf(attribute: Attribute): OoxmlAttribute {
  const kind =
    attribute.namespaceUri === XML_NAMESPACE && attribute.localName === 'space'
      ? 'xmlSpace'
      : attribute.namespaceUri === WML_NAMESPACE && attribute.localName === 'val'
        ? 'wmlVal'
        : 'genericExtension';
  return { ...attribute, kind } as OoxmlAttribute;
}

/** The tree under `rootId`, or a failure for a cycle, a missing node, or too deep a tree. */
function treeOf(
  rootId: string,
  nodes: ReadonlyMap<string, Model>,
  limits: DocumentLimits
): OoxmlNode | Failure {
  const path = new Set<string>();
  const build = (id: string, depth: number): OoxmlNode | Failure => {
    const node = nodes.get(id);
    if (!node) return fail('unknown-logical-id', id);
    if (node.text) return { id, kind: 'textValue', value: node.value };
    if (depth > limits.maxTreeDepth) return fail('tree-too-deep');
    if (path.has(id)) return fail('invalid-bound', id);
    path.add(id);
    const children: OoxmlNode[] = [];
    for (const child of node.children) {
      const built = build(child, depth + 1);
      if ('ok' in built) return built;
      children.push(built);
    }
    path.delete(id);
    return {
      id,
      kind: node.kind,
      namespaceUri: node.namespaceUri,
      localName: node.localName,
      ...(node.prefix !== undefined ? { prefix: node.prefix } : {}),
      namespaceBindings: [...node.bindings].map(([prefix, namespaceUri]) => ({
        prefix,
        namespaceUri,
      })),
      attributes: [...node.attributes.values()].map(attributeOf),
      children,
    } as OoxmlElement;
  };
  return build(rootId, 0);
}

/**
 * The part after `effects`: `base` as the room holds it, or no part for one the journal adds,
 * rooted at `rootId`. Answers the part as the bounded reader reads its XML, and that XML.
 */
export function editedOpaquePart(
  metadata: { readonly name: string; readonly contentType: string },
  base: OoxmlPart | null,
  rootId: string,
  effects: readonly CanonicalPrimitiveEffect[],
  limits: DocumentLimits
): { readonly ok: true; readonly part: OoxmlPart; readonly xml: string } | Failure {
  const nodes = new Map<string, Model>();
  modelOf(base?.root ?? null, nodes);
  for (const effect of effects) {
    const failure = apply(effect, nodes);
    if (failure) return failure;
  }
  const root = treeOf(rootId, nodes, limits);
  if ('ok' in root) return root;
  if (root.kind === 'textValue') return fail('invalid-bound', rootId);
  const xml = serializeOoxmlPart({ id: metadata.name, ...metadata, root });
  if (xml.length > limits.maxTextLength) return fail('text-too-long', metadata.name);
  const read = readOoxmlPart(xml, metadata);
  if (!read.ok) return fail('invalid-string', metadata.name);
  return { ok: true, part: read.part, xml };
}
