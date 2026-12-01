// A structural fuzz of the `setMathEquation` id alignment (`omml-align-ids.ts`) over parsed
// markup: random elements in three namespaces, with prefixes, declarations, attributes,
// repeated siblings, and text, under a random `m:oMath` (ECMA-376 Part 1, 22.1.2.77) and random
// outer declarations. Each round changes the tree, aligns it, and saves it.

import { expect, test } from 'bun:test';
import { readOoxmlPart, serializeOoxmlPart, type OoxmlNode } from '../index.ts';
import { alignEquationIds, outerNamespaceScope } from '../package/omml-align-ids.ts';
import { replaceNode } from '../package/ooxml-edit.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const URIS = [M, 'urn:a', 'urn:b'];
const PREFIXES = ['m', 'a', 'b', ''];
const metadata = {
  name: '/word/document.xml',
  contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
};

let seed = 2248;
const random = (limit: number) => {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  return (seed >>> 8) % limit;
};

interface Attribute {
  uri: string;
  prefix: string;
  local: string;
  value: string;
}
interface Element {
  uri: string;
  prefix: string;
  local: string;
  attributes: Attribute[];
  declarations: [string, string][];
  children: (Element | string)[];
}

function generate(depth: number): Element {
  const element: Element = {
    uri: URIS[random(3)]!,
    prefix: PREFIXES[random(4)]!,
    local: ['r', 'e', 'f', 'mr', 't'][random(5)]!,
    attributes: [],
    declarations: random(3) === 0 ? [[PREFIXES[random(4)]!, URIS[random(3)]!]] : [],
    children: [],
  };
  const used = new Set<string>();
  for (let index = random(3); index > 0; index -= 1) {
    const uri = random(2) ? '' : URIS[random(3)]!;
    const local = ['val', 'x'][random(2)]!;
    if (used.has(uri + local)) continue;
    used.add(uri + local);
    element.attributes.push({ uri, prefix: uri ? PREFIXES[random(3)]! : '', local, value: 'v' });
  }
  for (let index = depth > 0 ? random(4) : 0; index > 0; index -= 1) {
    element.children.push(random(4) === 0 ? `t${random(3)}` : generate(depth - 1));
  }
  if (random(4) === 0 && element.children.length) element.children.push(element.children[0]!);
  return element;
}

const copy = (element: Element): Element => JSON.parse(JSON.stringify(element));

function mutate(root: Element): Element {
  const result = copy(root);
  const all: Element[] = [];
  const walk = (element: Element) => {
    all.push(element);
    for (const child of element.children) if (typeof child !== 'string') walk(child);
  };
  walk(result);
  for (let times = 1 + random(3); times > 0; times -= 1) {
    const element = all[random(all.length)]!;
    const children = element.children;
    switch (random(9)) {
      case 0:
        if (children.length) children.splice(random(children.length), 1);
        break;
      case 1:
        children.splice(random(children.length + 1), 0, generate(1));
        break;
      case 2:
        children.reverse();
        break;
      case 3:
        element.attributes = [{ uri: '', prefix: '', local: 'val', value: `z${random(3)}` }];
        break;
      case 4:
        element.prefix = PREFIXES[random(4)]!;
        break;
      case 5:
        element.declarations = random(2) ? [] : [[PREFIXES[random(4)]!, URIS[random(3)]!]];
        break;
      case 6: {
        const at = children.findIndex((child) => typeof child === 'string');
        if (at >= 0) children[at] = `c${random(3)}`;
        break;
      }
      case 7:
        if (children.length) children.push(copy(children[random(children.length)] as Element));
        break;
      default:
        result.declarations = random(2) ? [] : [[PREFIXES[random(4)]!, URIS[random(3)]!]];
    }
  }
  return result;
}

/** Markup for `element`, with the declarations that its prefixes need in `scope`. */
function render(element: Element, scope: ReadonlyMap<string, string>): string {
  const inner = new Map(scope);
  const declared: [string, string][] = [];
  const bind = (prefix: string, uri: string) => {
    const at = declared.findIndex(([known]) => known === prefix);
    if (at >= 0) declared[at] = [prefix, uri];
    else declared.push([prefix, uri]);
    inner.set(prefix, uri);
  };
  for (const [prefix, uri] of element.declarations) bind(prefix, uri);
  if (inner.get(element.prefix) !== element.uri) bind(element.prefix, element.uri);
  for (const attribute of element.attributes) {
    if (!attribute.uri) continue;
    let prefix = attribute.prefix || 'a';
    if (inner.get(prefix) !== attribute.uri) {
      const taken = declared.some(([known, uri]) => known === prefix && uri !== attribute.uri);
      if (taken || prefix === element.prefix) prefix = `x${URIS.indexOf(attribute.uri)}`;
      if (inner.get(prefix) !== attribute.uri) bind(prefix, attribute.uri);
    }
    attribute.prefix = prefix;
  }
  const name = (prefix: string, local: string) => (prefix ? `${prefix}:${local}` : local);
  const declarations = declared
    .map(([prefix, uri]) => (prefix ? ` xmlns:${prefix}="${uri}"` : ` xmlns="${uri}"`))
    .join('');
  const attributes = element.attributes
    .map((a) => ` ${name(a.uri ? a.prefix : '', a.local)}="${a.value}"`)
    .join('');
  const children = element.children
    .map((child) => (typeof child === 'string' ? child : render(child, inner)))
    .join('');
  const tag = name(element.prefix, element.local);
  return `<${tag}${declarations}${attributes}>${children}</${tag}>`;
}

/** The part and its first equation, from document markup. */
function equationIn(xml: string) {
  const loaded = readOoxmlPart(xml, metadata);
  if (!loaded.ok) return null;
  type Element = Extract<OoxmlNode, { kind: 'generic' }>;
  const body = loaded.part.root.children[0] as Element;
  const paragraph = body.children[0] as Element;
  return { part: loaded.part, equation: paragraph.children[0] as Element };
}

const load = (math: string, outer: string) =>
  equationIn(`<w:document xmlns:w="${W}"><w:body><w:p${outer}>${math}</w:p></w:body></w:document>`);

const content = (node: OoxmlNode): unknown =>
  node.kind === 'textValue'
    ? node.value
    : [
        `${node.namespaceUri} ${node.localName}`,
        node.attributes.map((a) => `${a.namespaceUri} ${a.localName}=${a.value}`),
        node.children.map(content),
      ];

function resolves(node: OoxmlNode, scope: ReadonlyMap<string, string>): boolean {
  if (node.kind === 'textValue') return true;
  const inner = new Map(scope);
  for (const binding of node.namespaceBindings) inner.set(binding.prefix, binding.namespaceUri);
  if (inner.get(node.prefix ?? '') !== node.namespaceUri) return false;
  for (const a of node.attributes) {
    if (a.prefix !== undefined && a.prefix !== 'xml' && inner.get(a.prefix) !== a.namespaceUri) {
      return false;
    }
  }
  return node.children.every((child) => resolves(child, inner));
}

function relabel(node: OoxmlNode, label: string): OoxmlNode {
  if (node.kind === 'textValue') return { ...node, id: label + node.id };
  return {
    ...node,
    id: label + node.id,
    children: node.children.map((child) => relabel(child, label)),
  } as OoxmlNode;
}

function nodes(node: OoxmlNode, into: OoxmlNode[] = []): OoxmlNode[] {
  into.push(node);
  if (node.kind !== 'textValue') for (const child of node.children) nodes(child, into);
  return into;
}

test('alignment keeps the content and resolvable prefixes, and saves the replacement', () => {
  let rounds = 0;
  for (let round = 0; round < 400; round += 1) {
    const old = generate(3);
    Object.assign(old, { uri: M, local: 'oMath', prefix: ['m', '', 'mm', 'a'][random(4)] });
    if (random(2)) old.declarations.push([PREFIXES[random(4)]!, URIS[random(3)]!]);
    const changed = mutate(old);
    Object.assign(changed, { uri: M, local: 'oMath' });
    if (random(3) === 0) changed.prefix = 'm';
    const outerScope = new Map([['m', M]]);
    let outer = ` xmlns:m="${M}"`;
    for (const prefix of ['a', 'b']) {
      if (!random(2)) continue;
      outer += ` xmlns:${prefix}="urn:${prefix}"`;
      outerScope.set(prefix, `urn:${prefix}`);
    }
    const before = load(render(old, outerScope), outer);
    const after = load(render(changed, outerScope), outer);
    // The generator can repeat an attribute name; the reader refuses that markup.
    if (!before || !after) continue;
    rounds += 1;
    const previous = relabel(before.equation, 'old:') as typeof before.equation;
    const replacement = relabel(after.equation, 'new:') as typeof after.equation;
    const scope = outerNamespaceScope(before.part, before.equation.id);
    const aligned = alignEquationIds(previous, replacement, scope);

    expect(content(aligned)).toEqual(content(replacement));
    if (resolves(replacement, scope)) expect(resolves(aligned, scope)).toBe(true);
    const all = nodes(aligned);
    expect(new Set(all.map((node) => node.id)).size).toBe(all.length);
    const oldById = new Map(nodes(previous).map((node) => [node.id, node]));
    const newIds = new Set(nodes(replacement).map((node) => node.id));
    for (const node of all) {
      const kept = oldById.get(node.id);
      if (!kept) {
        expect(newIds.has(node.id)).toBe(true);
      } else if (kept.kind === 'textValue') {
        // A text value never changes under its old id.
        expect(node).toBe(kept);
      } else {
        // A kept id names an element with the same name.
        expect(node.kind !== 'textValue' && `${node.namespaceUri} ${node.localName}`).toBe(
          `${kept.namespaceUri} ${kept.localName}`
        );
      }
    }
    // The saved aligned equation reads back as the saved replacement.
    const savedContent = (node: OoxmlNode) => {
      const written = replaceNode(before.part, before.equation.id, node);
      if (!written.ok) throw new Error(written.issues[0]!.code);
      const reopened = equationIn(serializeOoxmlPart(written.part));
      return reopened ? content(reopened.equation) : null;
    };
    expect(savedContent(aligned)).toEqual(savedContent({ ...replacement, id: before.equation.id }));
  }
  expect(rounds).toBeGreaterThan(300);
});
