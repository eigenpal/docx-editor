// The two memo-filling walks of the stepped serializer, able to stop inside one block.
//
// A table row serializes as one block, and its cells can hold any block-level content, a nested
// table or thousands of paragraphs included (CT_Row, CT_Tc, CT_Tbl, ECMA-376 Part 1 §17.4.78,
// §17.4.65, §17.4.37). The namespace walk visits every such block once and stops after a fixed
// number of nodes. Like the synchronous walk, it counts the nodes it passes. Only elements that
// hold more than one step of them are divided when their markup is written. Smaller blocks take
// the ordinary serializer.

import {
  SERIALIZE_STEP_NODES,
  cacheBlockNamespaces,
  cacheMarkup,
  cachedMarkup,
  cachedNamespaceSummary,
  cachedNonEmptyPrefixUris,
  isLargeNode,
  isMemoizedBlock,
  recordNodeCount,
  serializationContext,
  type MemoizedBlock,
} from './ooxml-serialize-cache.ts';
import {
  addAlias,
  addElementNamespaces,
  addElementNonEmptyPrefixUris,
} from './ooxml-serialize-namespaces.ts';
import {
  canonicalSerializeNodeVisits,
  extendedBindings,
  inheritedPreserveOf,
  serializeInsideBlock,
  significantChildren,
  type ControlledPrefixes,
} from './ooxml-serialize.ts';
import {
  isRowFormatRecord,
  readRowForGridRecord,
  savedChildren,
} from './ooxml-table-grid-record.ts';
import type { OoxmlElement, OoxmlNode } from './ooxml-tree.ts';

/** What the walk has found so far in one block. */
interface BlockNames {
  readonly namespaceUris: Set<string>;
  readonly aliasUris: Map<string, Set<string>>;
  readonly nonEmpty: Set<string>;
  hasRowFormat: boolean;
}

interface Frame {
  readonly node: OoxmlElement;
  readonly children: readonly OoxmlNode[];
  readonly inherited: ReadonlyMap<string, string>;
  readonly bindings: ReadonlyMap<string, string>;
  /** The names of the closest enclosing block. */
  readonly names: BlockNames;
  next: number;
  nodeCount: number;
}

function openFrame(
  node: OoxmlElement,
  inherited: ReadonlyMap<string, string>,
  enclosing?: BlockNames
): Frame {
  const names =
    enclosing === undefined || isMemoizedBlock(node)
      ? {
          namespaceUris: new Set<string>(),
          aliasUris: new Map<string, Set<string>>(),
          nonEmpty: new Set<string>(),
          hasRowFormat: false,
        }
      : enclosing;
  const bindings = extendedBindings(inherited, node);
  addElementNamespaces(node, names.namespaceUris, names.aliasUris);
  addElementNonEmptyPrefixUris(node, bindings, names.nonEmpty);
  if (isRowFormatRecord(node)) names.hasRowFormat = true;
  return { node, children: node.children, inherited, bindings, names, next: 0, nodeCount: 1 };
}

/** Add what the memos know about `block` to `names`: its node count, or undefined on a miss. */
function addKnownBlock(
  block: MemoizedBlock,
  bindings: ReadonlyMap<string, string>,
  names: BlockNames
): number | undefined {
  const summary = cachedNamespaceSummary(block);
  const nonEmpty = summary && cachedNonEmptyPrefixUris(block, bindings);
  if (!summary || !nonEmpty) return undefined;
  for (const namespaceUri of summary.namespaceUris) names.namespaceUris.add(namespaceUri);
  for (const [prefix, namespaceUri] of summary.aliases)
    addAlias(names.aliasUris, prefix, namespaceUri);
  for (const namespaceUri of nonEmpty) names.nonEmpty.add(namespaceUri);
  if (summary.hasRowFormat) names.hasRowFormat = true;
  return summary.nodeCount;
}

/**
 * Fill both namespace memos of `block` and of the blocks inside it, or return undefined when
 * they are already filled for `bindings`.
 */
export function summarizeBlockSteps(
  block: MemoizedBlock,
  bindings: ReadonlyMap<string, string>
): Generator<void, void> | undefined {
  return cachedNamespaceSummary(block) && cachedNonEmptyPrefixUris(block, bindings)
    ? undefined
    : summarizeSteps(block, bindings);
}

function* summarizeSteps(
  block: MemoizedBlock,
  blockBindings: ReadonlyMap<string, string>
): Generator<void, void> {
  const stack: Frame[] = [openFrame(block, blockBindings)];
  let visited = 1;
  while (stack.length > 0) {
    if (visited >= SERIALIZE_STEP_NODES) {
      visited = 0;
      yield;
    }
    const frame = stack[stack.length - 1]!;
    if (frame.next < frame.children.length) {
      const child = frame.children[frame.next]!;
      frame.next += 1;
      visited += 1;
      if (child.kind === 'textValue') {
        frame.nodeCount += 1;
        continue;
      }
      const known = isMemoizedBlock(child)
        ? addKnownBlock(child, frame.bindings, frame.names)
        : undefined;
      if (known === undefined) stack.push(openFrame(child, frame.bindings, frame.names));
      else frame.nodeCount += known;
      continue;
    }
    stack.pop();
    const { node, names, nodeCount } = frame;
    recordNodeCount(node, nodeCount);
    const parent = stack[stack.length - 1];
    if (parent) parent.nodeCount += nodeCount;
    if (!isMemoizedBlock(node)) continue;
    const aliases = [...names.aliasUris].flatMap(([prefix, uris]) =>
      [...uris].map((uri) => [prefix, uri] as const)
    );
    cacheBlockNamespaces(
      node,
      frame.inherited,
      {
        namespaceUris: [...names.namespaceUris],
        aliases,
        nodeCount,
        hasRowFormat: names.hasRowFormat,
      },
      [...names.nonEmpty]
    );
    if (parent) addKnownBlock(node, frame.inherited, parent.names);
  }
}

/** Stands for the content of an element whose tags are written on their own. */
const CONTENT_MARK: OoxmlNode = { kind: 'textValue', id: '', value: '' };

/**
 * An element the serializer can write with other content in place of its own. The attributes of
 * a text element (CT_Text, ECMA-376 Part 1 §17.3.3.31) depend on its text, so it stays whole.
 */
function isDivisible(node: OoxmlNode): node is OoxmlElement {
  return (
    isLargeNode(node) &&
    node.kind !== 'text' &&
    node.kind !== 'deletedText' &&
    node.kind !== 'instrText'
  );
}

/**
 * Fill the markup memo of a large `block`, yielding inside it. The ordinary serializer writes
 * every tag and every smaller subtree, so the markup is what it writes for the whole block. The
 * memo is set once, at the end: a caller that stops early leaves nothing behind.
 */
export function* serializeLargeBlockSteps(
  block: MemoizedBlock,
  prefixes: ControlledPrefixes,
  blockBindings: ReadonlyMap<string, string>,
  blockPreserve: boolean
): Generator<void, void> {
  const context = serializationContext(prefixes.key, blockBindings, blockPreserve);
  if (cachedMarkup(block, context) !== undefined) return;
  const encoder = new TextEncoder();
  const encoded: Uint8Array[] = [];
  let length = 0;
  let pending: string[] = [];
  const flush = (): void => {
    const bytes = encoder.encode(pending.join(''));
    encoded.push(bytes);
    length += bytes.length;
    pending = [];
  };
  let visited = 0;
  const writeWhole = (
    node: OoxmlNode,
    bindings: ReadonlyMap<string, string>,
    preserve: boolean
  ): void => {
    const before = canonicalSerializeNodeVisits();
    serializeInsideBlock(node, prefixes, bindings, preserve, pending);
    visited += canonicalSerializeNodeVisits() - before;
  };
  function* writeDivided(
    node: OoxmlElement,
    inherited: ReadonlyMap<string, string>,
    inheritedPreserve: boolean
  ): Generator<void, void> {
    const bindings = extendedBindings(inherited, node);
    const preserve = inheritedPreserveOf(node.attributes, inheritedPreserve);
    const own = significantChildren(node, preserve);
    if (node.kind === 'table') {
      // The grid of a table comes before its rows, and depends on what they suggest.
      for (const row of own) {
        if (row.kind === 'tableRow') visited += readRowForGridRecord(row);
        if (visited < SERIALIZE_STEP_NODES) continue;
        visited = 0;
        yield;
      }
    }
    const children = savedChildren(node, own);
    const tags: string[] = [];
    const hollow = { ...node, children: [CONTENT_MARK] } as OoxmlElement;
    serializeInsideBlock(hollow, prefixes, inherited, inheritedPreserve, tags);
    // The last two entries are the mark, written as empty text, and the end tag.
    const endTag = tags.pop()!;
    for (const tag of tags) pending.push(tag);
    visited += 1;
    for (const child of children) {
      if (isDivisible(child)) yield* writeDivided(child, bindings, preserve);
      else writeWhole(child, bindings, preserve);
      if (visited < SERIALIZE_STEP_NODES) continue;
      visited = 0;
      flush();
      yield;
    }
    pending.push(endTag);
  }
  yield* writeDivided(block, blockBindings, blockPreserve);
  flush();
  const markup = new Uint8Array(length);
  let at = 0;
  for (const bytes of encoded) {
    markup.set(bytes, at);
    at += bytes.length;
  }
  cacheMarkup(block, context, markup);
}
