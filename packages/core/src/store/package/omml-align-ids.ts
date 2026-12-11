// Keep the node identities of an equation that a replacement does not change.
//
// `setMathEquation` writes a complete new `m:oMath` (ECMA-376 Part 1, 22.1.2.77). With fresh ids
// for every node, a one-cell edit of a matrix (22.1.2.60) replaced every node of the equation,
// and each edit added the whole subtree to a collaboration room again. The id rules are
// conservative, so that a concurrent edit of another participant lands where its author put it:
//
// 1. Same subtree. An old subtree stays (object and ids) only when a new one is identical to
//    it: the same namespace URIs, local names, attributes, and text, and each prefix that it
//    uses resolves to the same namespace URI at its new place.
// 2. Matching children. Children match from both ends first. In the middle, content that
//    occurs once in each list matches. Each match must meet rule 1, prefixes included. When
//    such matches cross (a move), the largest set in order stays, and a tie goes to the set
//    whose items moved the least. The other items are new.
// 3. Changed containers. Between two matches, when both sides hold the same number of
//    elements and the names agree place by place, each pair is a candidate. Otherwise only an
//    element whose name occurs once on each side of the gap is, in order. A candidate pair
//    keeps its id, and its children align by these rules again, only when the two stand for
//    each other: the name occurs once in each whole list, they hold a deep-identical child at
//    the same index, or each wraps one child of one name. So an insert or a delete of a row
//    keeps no row id in that gap, and a row that moved and changed keeps no id. A list with a
//    move keeps no id in its gaps.
// 4. Text. A text value that changes is a new node, never an edit of the old one.
// 5. Root declarations. The root keeps the id of the old root. It declares the prefixes of
//    the new root that the outer scope does not already bind to the same URI. It also keeps an
//    old root declaration only when the content needs it, and the new content does not use
//    that prefix from outside for another URI. So an old declaration that nothing needs goes,
//    and the result does not depend on the old declarations.
//
// One bottom-up pass gives each subtree an exact content key and the prefixes that it needs
// from outside. Each check is constant work per prefix, and the alignment is O(n log n) in
// the node count.

import { parentNodeOf } from './ooxml-edit.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from './ooxml-tree.ts';

type Scope = ReadonlyMap<string, string>;
/** Prefix → namespace URI that a subtree needs from outside; null when two uses disagree. */
type Needs = ReadonlyMap<string, string | null>;

const NO_NEEDS: Needs = new Map();

/** Exact content keys, shared by both trees: equal keys mean equal content by URI. */
class ContentKeys {
  private readonly interned = new Map<string, number>();
  readonly keys = new Map<OoxmlNode, number>();
  readonly needs = new Map<OoxmlNode, Needs>();

  visit(node: OoxmlNode): number {
    let signature: string;
    if (node.kind === 'textValue') {
      signature = `t${JSON.stringify(node.value)}`;
      this.needs.set(node, NO_NEEDS);
    } else {
      const parts: string[] = [node.kind, node.namespaceUri, node.localName];
      const needs = new Map<string, string | null>();
      const need = (prefix: string, uri: string) => {
        const known = needs.get(prefix);
        needs.set(prefix, known === undefined || known === uri ? uri : null);
      };
      need(node.prefix ?? '', node.namespaceUri);
      for (const attribute of node.attributes) {
        parts.push(attribute.namespaceUri, attribute.localName, attribute.value);
        // An attribute without a prefix is in no namespace; `xml` is always bound.
        if (attribute.prefix !== undefined && attribute.prefix !== 'xml') {
          need(attribute.prefix, attribute.namespaceUri);
        }
      }
      parts.push('|');
      for (const child of node.children) {
        parts.push(String(this.visit(child)));
        for (const [prefix, uri] of this.needs.get(child)!) {
          if (uri === null) needs.set(prefix, null);
          else need(prefix, uri);
        }
      }
      // A prefix that this element declares resolves inside the subtree.
      for (const binding of node.namespaceBindings) needs.delete(binding.prefix);
      this.needs.set(node, needs.size === 0 ? NO_NEEDS : needs);
      signature = JSON.stringify(parts);
    }
    let key = this.interned.get(signature);
    if (key === undefined) {
      key = this.interned.size;
      this.interned.set(signature, key);
    }
    this.keys.set(node, key);
    return key;
  }
}

function withBindings(scope: Scope, element: OoxmlElement): Scope {
  if (element.namespaceBindings.length === 0) return scope;
  const next = new Map(scope);
  for (const binding of element.namespaceBindings) next.set(binding.prefix, binding.namespaceUri);
  return next;
}

function sameName(previous: OoxmlNode, next: OoxmlNode): boolean {
  return (
    previous.kind !== 'textValue' &&
    next.kind !== 'textValue' &&
    previous.kind === next.kind &&
    previous.namespaceUri === next.namespaceUri &&
    previous.localName === next.localName
  );
}

class Aligner {
  constructor(private readonly content: ContentKeys) {}

  /** `previous` can stand where `next` is: equal content, and its prefixes resolve there. */
  private same(previous: OoxmlNode, next: OoxmlNode, scope: Scope): boolean {
    if (this.content.keys.get(previous) !== this.content.keys.get(next)) return false;
    for (const [prefix, uri] of this.content.needs.get(previous)!) {
      if (uri === null || scope.get(prefix) !== uri) return false;
    }
    return true;
  }

  /** The aligned form of `next`, which keeps the id of `previous`. Both are elements. */
  container(previous: OoxmlElement, next: OoxmlElement, scope: Scope): OoxmlNode {
    const inner = withBindings(scope, next);
    const children = this.children(previous.children, next.children, inner);
    return Object.freeze({
      ...next,
      id: previous.id,
      children: Object.freeze(children),
    }) as OoxmlNode;
  }

  private children(
    previous: readonly OoxmlNode[],
    next: readonly OoxmlNode[],
    scope: Scope
  ): OoxmlNode[] {
    const aligned: OoxmlNode[] = [...next];
    // Pairs of matched indexes, in order: content that is the same from both ends, then
    // content that occurs once in each list.
    const pairs: [number, number][] = [];
    let start = 0;
    while (
      start < previous.length &&
      start < next.length &&
      this.same(previous[start]!, next[start]!, scope)
    ) {
      pairs.push([start, start]);
      start += 1;
    }
    let previousEnd = previous.length;
    let nextEnd = next.length;
    const tail: [number, number][] = [];
    while (
      previousEnd > start &&
      nextEnd > start &&
      this.same(previous[previousEnd - 1]!, next[nextEnd - 1]!, scope)
    ) {
      previousEnd -= 1;
      nextEnd -= 1;
      tail.push([previousEnd, nextEnd]);
    }
    const middle = this.uniqueMatches(previous, next, start, previousEnd, nextEnd, scope);
    pairs.push(...middle.pairs);
    pairs.push(...tail.reverse());
    for (const [from, to] of pairs) aligned[to] = previous[from]!;
    // Rule 3. A gap between two matches keeps few ids: a move makes places unreliable, and a
    // wrong pair would move a cell edit of another participant into a neighbor.
    if (middle.moved) return aligned;
    const names = (list: readonly OoxmlNode[]) => {
      const counts = new Map<string, number>();
      for (const node of list) {
        const key = nameKey(node);
        if (key !== null) counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      return counts;
    };
    const before = names(previous);
    const after = names(next);
    const corresponds = (old: OoxmlNode, now: OoxmlNode) =>
      this.corresponds(old, now, before.get(nameKey(old)!) === 1 && after.get(nameKey(now)!) === 1);
    let previousAt = 0;
    let nextAt = 0;
    for (const [from, to] of [...pairs, [previous.length, next.length] as [number, number]]) {
      for (const [old, now] of gapPairs(previous, next, previousAt, from, nextAt, to)) {
        if (!corresponds(previous[old]!, next[now]!)) continue;
        aligned[now] = this.container(
          previous[old] as OoxmlElement,
          next[now] as OoxmlElement,
          scope
        );
      }
      previousAt = from + 1;
      nextAt = to + 1;
    }
    return aligned;
  }

  /**
   * Two same-name elements of a gap stand for each other when the name occurs once in each
   * list, when they hold a deep-identical child at the same index, or when each wraps exactly
   * one child of one name (a cell around its run). Rows that changed every cell, or moved and
   * changed, usually share no such child, so they keep no id and a concurrent edit in them is
   * lost. The write carries no move information, so rows of one cell, rows that hold an
   * identical cell at the same index, and moved columns still pair by place.
   */
  private corresponds(previous: OoxmlNode, next: OoxmlNode, unique: boolean): boolean {
    if (unique) return true;
    if (previous.kind === 'textValue' || next.kind === 'textValue') return false;
    const [first, only] = [previous.children, next.children];
    if (first.length === 1 && only.length === 1) {
      const [a, b] = [first[0]!, only[0]!];
      return (a.kind === 'textValue' && b.kind === 'textValue') || sameName(a, b);
    }
    for (let index = 0; index < Math.min(first.length, only.length); index += 1) {
      if (this.content.keys.get(first[index]!) === this.content.keys.get(only[index]!)) return true;
    }
    return false;
  }

  /**
   * Rule 2 in the middles: content that occurs exactly once in each list. When the candidates
   * cross, the longest chain in order stays; a tie goes to the chain that moved the least.
   * `moved` is true when a candidate was left out.
   */
  private uniqueMatches(
    previous: readonly OoxmlNode[],
    next: readonly OoxmlNode[],
    start: number,
    previousEnd: number,
    nextEnd: number,
    scope: Scope
  ): { pairs: [number, number][]; moved: boolean } {
    const count = (list: readonly OoxmlNode[], end: number) => {
      const counts = new Map<number, number[]>();
      for (let index = start; index < end; index += 1) {
        const key = this.content.keys.get(list[index]!)!;
        const at = counts.get(key);
        if (at) at.push(index);
        else counts.set(key, [index]);
      }
      return counts;
    };
    const before = count(previous, previousEnd);
    const after = count(next, nextEnd);
    const candidates: [number, number][] = [];
    for (let index = start; index < nextEnd; index += 1) {
      const key = this.content.keys.get(next[index]!)!;
      const mine = before.get(key);
      if (mine?.length !== 1 || after.get(key)?.length !== 1) continue;
      if (this.same(previous[mine[0]!]!, next[index]!, scope)) candidates.push([mine[0]!, index]);
    }
    const pairs = longestInOrder(candidates, previousEnd - start, start);
    return { pairs, moved: pairs.length < candidates.length };
  }
}

/** The name of an element, for matching in a gap; null for a text value. */
const nameKey = (node: OoxmlNode) =>
  node.kind === 'textValue' ? null : `${node.kind} ${node.namespaceUri} ${node.localName}`;

/**
 * Rule 3: the candidate pairs of a gap (old `[previousAt, previousEnd)`, new
 * `[nextAt, nextEnd)`). With equal sizes and the same names place by place, every pair is one.
 * Otherwise only an element whose name occurs once on each side of the gap is, in order: a
 * removed property element does not cost the content its ids. `corresponds` then decides.
 */
function gapPairs(
  previous: readonly OoxmlNode[],
  next: readonly OoxmlNode[],
  previousAt: number,
  previousEnd: number,
  nextAt: number,
  nextEnd: number
): [number, number][] {
  const size = previousEnd - previousAt;
  if (size === 0 || nextEnd === nextAt) return [];
  const pairs: [number, number][] = [];
  if (size === nextEnd - nextAt) {
    for (let offset = 0; offset < size; offset += 1) {
      if (!sameName(previous[previousAt + offset]!, next[nextAt + offset]!)) break;
      pairs.push([previousAt + offset, nextAt + offset]);
    }
    if (pairs.length === size) return pairs;
    pairs.length = 0;
  }
  const count = (list: readonly OoxmlNode[], start: number, end: number) => {
    const at = new Map<string, number | null>();
    for (let index = start; index < end; index += 1) {
      const key = nameKey(list[index]!);
      if (key !== null) at.set(key, at.has(key) ? null : index);
    }
    return at;
  };
  const before = count(previous, previousAt, previousEnd);
  const after = count(next, nextAt, nextEnd);
  let last = previousAt - 1;
  for (const [key, now] of after) {
    const old = before.get(key);
    if (now === null || old === undefined || old === null || old <= last) continue;
    pairs.push([old, now]);
    last = old;
  }
  return pairs;
}

/** A chain: its length, its total move distance, and its last candidate. */
type Chain = { length: number; distance: number; last: number };

const better = (a: Chain, b: Chain) =>
  a.length > b.length || (a.length === b.length && a.distance < b.distance);

/**
 * The longest subsequence of `candidates` (in `next` order) whose `previous` indexes increase,
 * with the least total distance |from - to| among the longest. A Fenwick tree over the
 * `previous` indexes gives the best chain that ends below each index: O(k log n).
 */
function longestInOrder(
  candidates: readonly [number, number][],
  size: number,
  offset: number
): [number, number][] {
  if (candidates.length < 2) return [...candidates];
  const NONE: Chain = { length: 0, distance: 0, last: -1 };
  const tree: Chain[] = Array.from({ length: size + 1 }, () => NONE);
  const previousOf: number[] = [];
  let best = NONE;
  candidates.forEach(([from, to], index) => {
    let found = NONE;
    // The best chain over the indexes below `from` (positions 1..from - offset).
    for (let at = from - offset; at > 0; at -= at & -at) {
      if (better(tree[at]!, found)) found = tree[at]!;
    }
    const chain = {
      length: found.length + 1,
      distance: found.distance + Math.abs(from - to),
      last: index,
    };
    previousOf.push(found.last);
    for (let at = from - offset + 1; at <= size; at += at & -at) {
      if (better(chain, tree[at]!)) tree[at] = chain;
    }
    if (better(chain, best)) best = chain;
  });
  const pairs: [number, number][] = [];
  for (let at = best.last; at >= 0; at = previousOf[at]!) pairs.push(candidates[at]!);
  return pairs.reverse();
}

/**
 * `replacement` aligned with `previous`: it takes the id of `previous` at its root, and keeps
 * old subtrees and element ids by the rules in the file comment. `outerScope` holds the
 * namespace bindings in effect where the equation sits. The result has the content of
 * `replacement`, by namespace URI, local name, attributes, and text, and its root declares
 * only what its content needs (rule 5).
 */
export function alignEquationIds(
  previous: OoxmlElement,
  replacement: OoxmlElement,
  outerScope: Scope
): OoxmlNode {
  const content = new ContentKeys();
  content.visit(previous);
  content.visit(replacement);
  const declared = new Set(replacement.namespaceBindings.map((binding) => binding.prefix));
  const own = replacement.namespaceBindings.filter(
    (binding) => outerScope.get(binding.prefix) !== binding.namespaceUri
  );
  // An old declaration is a candidate when the new root does not declare its prefix, the outer
  // scope does not already give it, and the new content does not use that prefix from outside
  // for another namespace URI.
  const uses = content.needs.get(replacement)!;
  const candidates = previous.namespaceBindings.filter((binding) => {
    const use = uses.get(binding.prefix);
    return (
      !declared.has(binding.prefix) &&
      outerScope.get(binding.prefix) !== binding.namespaceUri &&
      (use === undefined || use === binding.namespaceUri)
    );
  });
  const aligned = new Aligner(content).container(
    previous,
    { ...replacement, namespaceBindings: [...own, ...candidates] },
    outerScope
  ) as OoxmlElement;
  // Keep only the candidates that the content needs: a kept old node, or new content that
  // uses the prefix for the same URI.
  const needed = outsideNeeds(aligned, content);
  return Object.freeze({
    ...aligned,
    namespaceBindings: Object.freeze([
      ...own,
      ...candidates.filter((binding) => needed.has(binding.prefix)),
    ]),
  }) as OoxmlNode;
}

/** The prefixes that the children of `root` need from outside `root`'s own element. */
function outsideNeeds(root: OoxmlElement, content: ContentKeys): Set<string> {
  const needed = new Set<string>();
  const visit = (node: OoxmlNode, declared: ReadonlySet<string>) => {
    if (node.kind === 'textValue') return;
    const known = content.needs.get(node);
    if (known) {
      // An unchanged subtree, old or new: its needs are already known.
      for (const prefix of known.keys()) if (!declared.has(prefix)) needed.add(prefix);
      return;
    }
    const inner = new Set(declared);
    for (const binding of node.namespaceBindings) inner.add(binding.prefix);
    if (!inner.has(node.prefix ?? '')) needed.add(node.prefix ?? '');
    for (const attribute of node.attributes) {
      if (attribute.prefix !== undefined && attribute.prefix !== 'xml') {
        if (!inner.has(attribute.prefix)) needed.add(attribute.prefix);
      }
    }
    for (const child of node.children) visit(child, inner);
  };
  for (const child of root.children) visit(child, new Set());
  return needed;
}

/** The namespace bindings in effect at the parent of node `nodeId` in `part`. */
export function outerNamespaceScope(part: OoxmlPart, nodeId: string): Map<string, string> {
  const ancestors: OoxmlElement[] = [];
  for (let node = parentNodeOf(part, nodeId); node; node = parentNodeOf(part, node.id)) {
    ancestors.push(node);
  }
  const scope = new Map<string, string>();
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    for (const binding of ancestors[index]!.namespaceBindings) {
      scope.set(binding.prefix, binding.namespaceUri);
    }
  }
  return scope;
}
