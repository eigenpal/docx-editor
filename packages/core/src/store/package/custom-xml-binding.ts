// The value a `w:dataBinding` points at, read from a part inside the package.
//
// A bound content control mirrors one node of a data store: a custom XML part named by its
// `ds:itemID`, or one of the two document-property parts, which have fixed store IDs. The
// control's `w:xpath` selects the node. The cached text in `w:sdtContent` is only the last
// rendering of that node, so a document whose store changed after save shows stale text until
// the binding is read again. A two-way control writes its value back to the same node
// (`writeBoundValue`), as `w:dataBinding` (ECMA-376 Part 1, §17.5.2.6) requires.
//
// SECURITY: the store ID, the XPath and the prefix mappings are file-supplied. Only parts the
// package already carries are read; nothing outside the package is ever resolved. The XPath
// reader accepts one bounded shape, a path of child steps (`/`) and descendant steps (`//`)
// with optional positions, ending in an element, an attribute or `text()`, and refuses
// everything else. Lengths, step counts and positions are capped, and the walk visits at most
// `MAX_VISITED_NODES` nodes.

import { customXmlDataParts } from './custom-xml-part.ts';
import { documentPropertiesPart } from './document-property-writes.ts';
import type { OoxmlPackage } from './ooxml-package.ts';
import { resolveInternalTarget } from './opc-names.ts';
import type { OoxmlElement, OoxmlNode } from './ooxml-tree.ts';
import { isValidNCName } from './qname.ts';

/** Store ID of the core document properties (`docProps/core.xml`). */
export const CORE_PROPERTIES_STORE_ID = '{6C3C8BC8-F283-45AE-878A-BAB7291924A1}';
/** Store ID of the extended document properties (`docProps/app.xml`). */
export const EXTENDED_PROPERTIES_STORE_ID = '{6668398D-A668-4E3E-A5EB-62B293D839F1}';

const EXTENDED_PROPERTIES_REL =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties';

const MAX_XPATH_LENGTH = 1024;
const MAX_STEPS = 32;
const MAX_POSITION = 100_000;
const MAX_MAPPINGS_LENGTH = 8192;
/** A bound value longer than this is not a field value; the cached text stays. */
export const MAX_BOUND_VALUE_LENGTH = 32_768;
const MAX_TEXT_NODES = 10_000;
/** The most nodes one evaluation visits, across every descendant step. */
const MAX_VISITED_NODES = 200_000;

interface ElementStep {
  readonly kind: 'element';
  readonly namespaceUri: string;
  readonly localName: string;
  /** 1-based position among same-named siblings; absent means the first. */
  readonly position: number;
  /**
   * The step follows `//`: it selects a matching child of the context node or of any of its
   * descendants (`/descendant-or-self::node()/child::name`), the first one in document order.
   */
  readonly descendant: boolean;
}

interface AttributeStep {
  readonly kind: 'attribute';
  readonly namespaceUri: string;
  readonly localName: string;
}

type Step = ElementStep | AttributeStep | { readonly kind: 'text' };

/** `xmlns:p='uri'` pairs, as `w:prefixMappings` writes them. Null when malformed. */
export function parsePrefixMappings(value: string | undefined): ReadonlyMap<string, string> | null {
  const mappings = new Map<string, string>();
  if (value === undefined || value.trim() === '') return mappings;
  if (value.length > MAX_MAPPINGS_LENGTH) return null;
  // One declaration per match; the classes cannot overlap, so the scan is linear.
  const declaration = /xmlns:([^\s=]+)\s*=\s*(?:'([^']*)'|"([^"]*)")/g;
  let consumed = '';
  for (const match of value.matchAll(declaration)) {
    const prefix = match[1]!;
    if (!isValidNCName(prefix)) return null;
    mappings.set(prefix, match[2] ?? match[3] ?? '');
    consumed += match[0];
  }
  // Anything besides declarations and whitespace is a shape this reader does not know.
  if (value.replace(declaration, '').trim() !== '' || consumed === '') return null;
  return mappings;
}

function qualifiedName(
  name: string,
  mappings: ReadonlyMap<string, string>
): { readonly namespaceUri: string; readonly localName: string } | null {
  const colon = name.indexOf(':');
  if (colon === -1) return isValidNCName(name) ? { namespaceUri: '', localName: name } : null;
  const prefix = name.slice(0, colon);
  const localName = name.slice(colon + 1);
  const namespaceUri = mappings.get(prefix);
  if (namespaceUri === undefined || !isValidNCName(localName)) return null;
  return { namespaceUri, localName };
}

/** Parse the supported XPath shape, or null for any other expression. */
export function parseBindingXPath(
  xpath: string | undefined,
  mappings: ReadonlyMap<string, string>
): readonly Step[] | null {
  if (!xpath || xpath.length > MAX_XPATH_LENGTH || !xpath.startsWith('/')) return null;
  // `//` marks the next step as a descendant step; an empty part is that marker.
  const parts = xpath.slice(1).split('/');
  if (parts.length === 0 || parts.length > MAX_STEPS) return null;
  const steps: Step[] = [];
  let descendant = false;
  for (const [index, raw] of parts.entries()) {
    const last = index === parts.length - 1;
    const part = raw.trim();
    if (part === '') {
      // Only one marker per step, and never as the last part (`/a//`).
      if (descendant || last) return null;
      descendant = true;
      continue;
    }
    if (part === 'text()') {
      if (!last || steps.length === 0 || descendant) return null;
      steps.push({ kind: 'text' });
      continue;
    }
    if (part.startsWith('@')) {
      const name =
        last && steps.length > 0 && !descendant ? qualifiedName(part.slice(1), mappings) : null;
      if (!name) return null;
      steps.push({ kind: 'attribute', ...name });
      continue;
    }
    const match = /^([^[\]]+)(?:\[(\d{1,6})\])?$/.exec(part);
    if (!match) return null;
    const name = qualifiedName(match[1]!, mappings);
    const position = match[2] === undefined ? 1 : Number(match[2]);
    if (!name || position < 1 || position > MAX_POSITION) return null;
    steps.push({ kind: 'element', ...name, position, descendant });
    descendant = false;
  }
  return steps;
}

function isElement(node: OoxmlNode): node is OoxmlElement {
  return node.kind !== 'textValue';
}

/** Concatenated text of an element's descendants, or null when it is too large. */
function stringValue(element: OoxmlElement): string | null {
  let text = '';
  let visited = 0;
  const stack: OoxmlNode[] = [element];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (++visited > MAX_TEXT_NODES) return null;
    if (node.kind === 'textValue') {
      text += node.value;
      if (text.length > MAX_BOUND_VALUE_LENGTH) return null;
      continue;
    }
    for (let i = node.children.length - 1; i >= 0; i -= 1) stack.push(node.children[i]!);
  }
  return text;
}

/**
 * The node a binding selects: an element, an attribute of an element, or the text children of
 * an element (`text()`).
 */
export type BindingTarget =
  | { readonly kind: 'element'; readonly element: OoxmlElement }
  | {
      readonly kind: 'attribute';
      readonly element: OoxmlElement;
      readonly namespaceUri: string;
      readonly localName: string;
    }
  | { readonly kind: 'text'; readonly element: OoxmlElement };

/** A visit budget shared by every step of one evaluation. */
interface VisitBudget {
  remaining: number;
}

function sameName(element: OoxmlElement, step: ElementStep): boolean {
  return element.localName === step.localName && element.namespaceUri === step.namespaceUri;
}

/** The `position`-th child of `parent` with the step's name, or null. */
function childAt(
  parent: OoxmlElement,
  step: ElementStep,
  budget: VisitBudget
): OoxmlElement | null {
  let seen = 0;
  for (const child of parent.children) {
    if (--budget.remaining < 0) return null;
    if (!isElement(child) || !sameName(child, step)) continue;
    seen += 1;
    if (seen === step.position) return child;
  }
  return null;
}

/**
 * The first element in document order that a step selects from `context`. A child step reads
 * the context's children. A descendant step reads every descendant in document order and takes
 * the first that is the `position`-th same-named child of its own parent. The document node
 * above the store root is the context for the first step; its only child is the root.
 */
function selectStep(
  context: OoxmlElement | null,
  root: OoxmlElement,
  step: ElementStep,
  budget: VisitBudget
): OoxmlElement | null {
  if (!step.descendant) {
    if (context === null) return step.position === 1 && sameName(root, step) ? root : null;
    return childAt(context, step, budget);
  }
  if (context === null && step.position === 1 && sameName(root, step)) return root;
  const start = context ?? root;
  // Preorder: each entry is an element and, when it has the step's name, its 1-based place
  // among same-named siblings. Children are pushed in reverse so they pop in order.
  const stack: { readonly element: OoxmlElement; readonly ordinal: number }[] = [];
  const pushChildren = (parent: OoxmlElement): void => {
    const children: { readonly element: OoxmlElement; readonly ordinal: number }[] = [];
    let seen = 0;
    for (const child of parent.children) {
      if (!isElement(child)) continue;
      const ordinal = sameName(child, step) ? (seen += 1) : 0;
      children.push({ element: child, ordinal });
    }
    budget.remaining -= children.length;
    for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i]!);
  };
  pushChildren(start);
  while (stack.length > 0 && budget.remaining >= 0) {
    budget.remaining -= 1;
    const { element, ordinal } = stack.pop()!;
    if (ordinal === step.position) return element;
    pushChildren(element);
  }
  return null;
}

/** The node parsed steps select in a store, or null when nothing matches. */
export function resolveBindingTarget(
  root: OoxmlElement,
  steps: readonly Step[]
): BindingTarget | null {
  if (steps[0]?.kind !== 'element') return null;
  const budget: VisitBudget = { remaining: MAX_VISITED_NODES };
  let current: OoxmlElement | null = null;
  for (const step of steps) {
    if (step.kind === 'attribute') {
      if (!current) return null;
      const found = current.attributes.some(
        (entry) => entry.localName === step.localName && entry.namespaceUri === step.namespaceUri
      );
      return found
        ? {
            kind: 'attribute',
            element: current,
            namespaceUri: step.namespaceUri,
            localName: step.localName,
          }
        : null;
    }
    if (step.kind === 'text') return current ? { kind: 'text', element: current } : null;
    current = selectStep(current, root, step, budget);
    if (!current) return null;
  }
  return current ? { kind: 'element', element: current } : null;
}

/** The string value of a binding target, or null when it is too large to be a field value. */
export function bindingTargetValue(target: BindingTarget): string | null {
  if (target.kind === 'attribute') {
    const attribute = target.element.attributes.find(
      (entry) => entry.localName === target.localName && entry.namespaceUri === target.namespaceUri
    );
    if (!attribute || attribute.value.length > MAX_BOUND_VALUE_LENGTH) return null;
    return attribute.value;
  }
  if (target.kind === 'text') {
    let text = '';
    for (const child of target.element.children)
      if (child.kind === 'textValue') text += child.value;
    return text.length > MAX_BOUND_VALUE_LENGTH ? null : text;
  }
  return stringValue(target.element);
}

/** Evaluate parsed steps against a store's root element. Null when nothing matches. */
export function evaluateBindingXPath(root: OoxmlElement, steps: readonly Step[]): string | null {
  const target = resolveBindingTarget(root, steps);
  return target ? bindingTargetValue(target) : null;
}

/**
 * The parts a package carries as binding stores, by upper-cased store ID: every custom XML
 * data part the main document relates to, and the two document-property parts.
 */
export function bindingStoreParts(pkg: OoxmlPackage): ReadonlyMap<string, string> {
  const parts = new Map<string, string>();
  for (const data of customXmlDataParts(pkg, pkg.mainDocumentPart)) {
    const id = data.itemId.toUpperCase();
    if (pkg.parts.has(data.partName) && !parts.has(id)) parts.set(id, data.partName);
  }
  const core = documentPropertiesPart(pkg);
  if (core) parts.set(CORE_PROPERTIES_STORE_ID, core.name);
  const app = (pkg.relationships.get('/') ?? []).find(
    (rel) => rel.type === EXTENDED_PROPERTIES_REL && rel.targetMode !== 'External'
  );
  const target = app ? resolveInternalTarget('/', app.rawTarget) : null;
  if (target?.ok && pkg.parts.has(target.partName))
    parts.set(EXTENDED_PROPERTIES_STORE_ID, target.partName);
  return parts;
}

/** The store roots a package carries, by upper-cased store ID (see `bindingStoreParts`). */
export function bindingStores(pkg: OoxmlPackage): ReadonlyMap<string, OoxmlElement> {
  const stores = new Map<string, OoxmlElement>();
  for (const [id, name] of bindingStoreParts(pkg)) {
    const part = pkg.parts.get(name);
    if (part) stores.set(id, part.root);
  }
  return stores;
}

/** The binding as `w:dataBinding` declares it. */
export interface DataBindingSource {
  readonly xpath?: string;
  readonly storeItemID?: string;
  readonly prefixMappings?: string;
}

/** The store root a binding names, or undefined when the package has no such store. */
function storeOf(
  stores: ReadonlyMap<string, OoxmlElement>,
  binding: DataBindingSource
): OoxmlElement | undefined {
  const id = binding.storeItemID?.trim().toUpperCase();
  return id ? stores.get(id) : undefined;
}

/**
 * The node a binding points at, or null when the store is absent, the expression is outside
 * the supported shape, or nothing matches. Such a binding is not connected (§17.5.2.6): the
 * control keeps its own content and an edit to it writes nothing back.
 */
export function boundTargetOf(
  stores: ReadonlyMap<string, OoxmlElement>,
  binding: DataBindingSource
): BindingTarget | null {
  const root = storeOf(stores, binding);
  if (!root) return null;
  const mappings = parsePrefixMappings(binding.prefixMappings);
  if (!mappings) return null;
  const steps = parseBindingXPath(binding.xpath, mappings);
  return steps ? resolveBindingTarget(root, steps) : null;
}

/**
 * The current value of the node a binding points at, or null when the store is absent, the
 * expression is outside the supported shape, or nothing matches.
 */
export function boundValueOf(
  stores: ReadonlyMap<string, OoxmlElement>,
  binding: DataBindingSource
): string | null {
  const target = boundTargetOf(stores, binding);
  return target ? bindingTargetValue(target) : null;
}

/**
 * The target element with `value` written to it, or null when the target cannot hold a
 * string: an element with element children, whose value is the text of many nodes. An
 * element or `text()` target keeps its attributes and takes `value` as its only text; an
 * empty value leaves no text node. `textId` names the new text node.
 */
export function elementWithBoundValue(
  target: BindingTarget,
  value: string,
  textId: string
): OoxmlElement | null {
  const { element } = target;
  if (target.kind === 'attribute') {
    return {
      ...element,
      attributes: element.attributes.map((entry) =>
        entry.localName === target.localName && entry.namespaceUri === target.namespaceUri
          ? { ...entry, value }
          : entry
      ),
    } as OoxmlElement;
  }
  if (target.kind === 'element' && element.children.some(isElement)) return null;
  const kept = element.children.filter(isElement);
  const text = value === '' ? [] : [{ id: textId, kind: 'textValue' as const, value }];
  return { ...element, children: [...kept, ...text] } as OoxmlElement;
}
