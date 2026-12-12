/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Range markers inside content an input already deletes.
 *
 * Both inputs compare in their accepted state. Accepting a deletion (`w:del`, ECMA-376 Part 1
 * 17.13.5.14, or `w:moveFrom`, 17.13.5.22, both CT_RunTrackChange) removes its content, and
 * with it every range marker the deletion holds. A bookmark (`w:bookmarkStart` 17.13.6.2 and
 * `w:bookmarkEnd` 17.13.6.1, CT_Bookmark and CT_MarkupRange) or a comment range
 * (`w:commentRangeStart` 17.13.4.4 and `w:commentRangeEnd` 17.13.4.3, CT_MarkupRange) can have
 * its other end outside the deletion, and a comment keeps its anchor in a reference run
 * (`w:commentReference` 17.13.4.5, CT_Markup). Each start needs its end with the same `w:id`,
 * and each comment needs its reference. So the markers and comment references of deleted
 * content move out of the deletion to the place where the deleted content was, before the
 * input is accepted. The deleted content itself still goes.
 *
 * A deleted table row (`w:tr`, 17.4.78, CT_Row, whose `w:trPr` holds `w:del`, 17.13.5.12,
 * CT_TrackChange) goes whole on accept too. Only its markers and comment references whose
 * partner is outside the row move; a range that the row holds whole goes with it. They move
 * into a paragraph of the nearest kept row, or beside the table when no row of it stays.
 *
 * A deletion that holds a whole comment (its start, end, and reference) keeps all three. The
 * accepted original then has the comment anchored on no content: a zero-width range.
 */
import type { OoxmlNode, OoxmlPart } from '@docx-editor.dev/core/store';
import { attributeOf, childNamed } from './xml-fragments.ts';

type Element = Exclude<OoxmlNode, { kind: 'textValue' }>;

const WML = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** Zero-width markers that pair by `w:id` across content. */
function isPairedMarker(node: Element): boolean {
  switch (node.kind) {
    case 'bookmarkStart':
    case 'bookmarkEnd':
    case 'commentRangeStart':
    case 'commentRangeEnd':
      return true;
    case 'generic':
      return (
        node.namespaceUri === WML &&
        (node.localName === 'permStart' || node.localName === 'permEnd')
      );
    default:
      return false;
  }
}

const isDeletion = (node: Element) =>
  node.kind === 'revisionDelete' || node.kind === 'revisionMoveFrom';

/** A copy of a node and its subtree under new node ids, so that it can sit beside the original. */
function copied(node: OoxmlNode, suffix: string): OoxmlNode {
  if (node.kind === 'textValue') return { ...node, id: `${node.id}${suffix}` };
  return {
    ...node,
    id: `${node.id}${suffix}`,
    children: node.children.map((child) => copied(child, suffix)),
  } as OoxmlNode;
}

/** The pairing family and `w:id` of a marker or a comment reference. */
function pairKey(node: Element): string | undefined {
  let family: string;
  switch (node.kind) {
    case 'bookmarkStart':
    case 'bookmarkEnd':
      family = 'bookmark';
      break;
    case 'commentRangeStart':
    case 'commentRangeEnd':
    case 'commentReference':
      family = 'comment';
      break;
    default:
      if (!isPairedMarker(node)) return undefined;
      family = 'perm';
  }
  return `${family}:${attributeOf(node, 'id', WML) ?? ''}`;
}

/**
 * How many markers and comment references of each pairing key `node` holds. With
 * `markersOnly`, comment references do not count.
 */
function countKeys(
  node: Element,
  counts: Map<string, number>,
  markersOnly = false
): Map<string, number> {
  const key = markersOnly && !isPairedMarker(node) ? undefined : pairKey(node);
  if (key !== undefined) counts.set(key, (counts.get(key) ?? 0) + 1);
  for (const child of node.children)
    if (child.kind !== 'textValue') countKeys(child, counts, markersOnly);
  return counts;
}

export type Moves = (node: Element) => boolean;
const ALL: Moves = () => true;

/**
 * Content without the markers and comment references that `moves` selects, which go to
 * `out` in document order. A reference run stays with its other content; a copy holds its
 * properties and moved references.
 */
function stripped(node: Element, out: OoxmlNode[], moves: Moves = ALL): Element {
  let changed = false;
  const children: OoxmlNode[] = [];
  for (const child of node.children) {
    if (child.kind === 'textValue') {
      children.push(child);
    } else if (isPairedMarker(child) && moves(child)) {
      out.push(child);
      changed = true;
    } else if (
      child.kind === 'run' &&
      child.children.some((item) => item.kind === 'commentReference' && moves(item))
    ) {
      const moved = (item: OoxmlNode) => item.kind === 'commentReference' && moves(item);
      out.push(
        copied(
          {
            ...child,
            children: child.children.filter((item) => item.kind === 'runProperties' || moved(item)),
          } as OoxmlNode,
          '~reference'
        )
      );
      children.push({
        ...child,
        children: child.children.filter((item) => !moved(item)),
      } as OoxmlNode);
      changed = true;
    } else {
      const next = stripped(child, out, moves);
      if (next !== child) changed = true;
      children.push(next);
    }
  }
  return changed ? ({ ...node, children } as Element) : node;
}

/** A table row that its `w:trPr` marks as deleted (`w:del`, 17.13.5.12). */
function isDeletedRow(node: OoxmlNode): boolean {
  if (node.kind !== 'tableRow') return false;
  const properties = childNamed(node, 'trPr');
  return properties?.namespaceUri === WML && childNamed(properties, 'del') !== undefined;
}

const isParagraph = (node: OoxmlNode): node is Element => node.kind === 'paragraph';

/** `paragraph` with `items` at its start (after its properties) or at its end. */
function withItems(paragraph: Element, items: readonly OoxmlNode[], atEnd: boolean): Element {
  const children = [...paragraph.children];
  const first = children.findIndex(
    (child) => child.kind !== 'textValue' && child.localName !== 'pPr'
  );
  children.splice(atEnd || first < 0 ? children.length : first, 0, ...items);
  return { ...paragraph, children } as Element;
}

/**
 * `children` with `items` in the paragraph nearest `index` that `pick` finds: first the
 * nearest one before `index`, at its end, then the nearest one after, at its start. False
 * when no paragraph takes them.
 */
function placeItems(
  children: OoxmlNode[],
  index: number,
  items: readonly OoxmlNode[],
  pick: (node: OoxmlNode, atEnd: boolean) => Element | null
): boolean {
  if (items.length === 0) return true;
  for (const [from, step, atEnd] of [
    [index - 1, -1, true],
    [index + 1, 1, false],
  ] as const) {
    for (let at = from; at >= 0 && at < children.length; at += step) {
      const next = pick(children[at]!, atEnd);
      if (next === null) continue;
      children[at] = next;
      return true;
    }
  }
  return false;
}

/** A paragraph of a kept table row that takes `items`, or null. */
function paragraphTaking(
  items: readonly OoxmlNode[]
): (node: OoxmlNode, atEnd: boolean) => Element | null {
  const inParagraphs = (container: Element, atEnd: boolean): Element | null => {
    const children = [...container.children];
    const order = children.map((_, at) => at);
    for (const at of atEnd ? order.reverse() : order) {
      const child = children[at]!;
      if (!isParagraph(child)) continue;
      children[at] = withItems(child, items, atEnd);
      return { ...container, children } as Element;
    }
    return null;
  };
  return (node, atEnd) => {
    if (node.kind !== 'tableRow' || isDeletedRow(node)) return null;
    const children: OoxmlNode[] = [...node.children];
    const order = children.map((_, at) => at);
    for (const at of atEnd ? order.reverse() : order) {
      const cell = children[at]!;
      if (cell.kind !== 'tableCell') continue;
      const next = inParagraphs(cell, atEnd);
      if (next === null) continue;
      children[at] = next;
      return { ...node, children } as Element;
    }
    return null;
  };
}

/**
 * A table without the escaping markers and references of its deleted rows. Each row's items
 * go into a paragraph of the nearest kept row. When no row takes them, markers stay in the
 * table before the row, and reference runs go. When no row of the table stays,
 * every item leaves the table in `out`.
 */
function keptRowMarkers(
  table: Element,
  counts: ReadonlyMap<string, number>
): { table: Element; out: OoxmlNode[] } {
  const unchanged = { table, out: [] };
  if (!table.children.some(isDeletedRow)) return unchanged;
  const allGo = !table.children.some((child) => child.kind === 'tableRow' && !isDeletedRow(child));
  const children: OoxmlNode[] = [];
  const moved: { index: number; items: OoxmlNode[] }[] = [];
  const out: OoxmlNode[] = [];
  for (const child of table.children) {
    if (!isDeletedRow(child)) {
      children.push(child);
      continue;
    }
    const row = child as Element;
    const inRow = countKeys(row, new Map());
    const moves: Moves = (node) => {
      const key = pairKey(node);
      return key !== undefined && inRow.get(key) !== counts.get(key);
    };
    const items: OoxmlNode[] = [];
    const rest = stripped(row, items, moves);
    if (items.length === 0) {
      children.push(row);
      continue;
    }
    if (allGo) pushAllNodes(out, items);
    else moved.push({ index: children.length, items });
    children.push(rest);
  }
  if (out.length === 0 && moved.length === 0) return unchanged;
  // Later rows first, so that the markers placed before a row keep the indexes of the others.
  for (const { index, items } of moved.reverse()) {
    if (placeItems(children, index, items, paragraphTaking(items))) continue;
    children.splice(index, 0, ...items.filter((item) => item.kind !== 'run'));
  }
  return { table: { ...table, children } as Element, out };
}

const pushAllNodes = (target: OoxmlNode[], items: readonly OoxmlNode[]) => {
  for (const item of items) target.push(item);
};

function hoisted(node: Element, counts: ReadonlyMap<string, number>): Element {
  let changed = false;
  const children: OoxmlNode[] = [];
  const moved: { index: number; items: OoxmlNode[] }[] = [];
  for (const child of node.children) {
    if (child.kind === 'textValue') {
      children.push(child);
      continue;
    }
    if (isDeletion(child)) {
      const markers: OoxmlNode[] = [];
      const rest = stripped(child, markers);
      if (markers.length > 0) changed = true;
      // A deletion left with nothing but white space between its elements goes.
      if (rest.children.some((item) => item.kind !== 'textValue') || markers.length === 0)
        children.push(rest);
      pushAllNodes(children, markers);
      continue;
    }
    let next = hoisted(child, counts);
    if (next.kind === 'table') {
      const kept = keptRowMarkers(next, counts);
      next = kept.table;
      if (kept.out.length > 0) moved.push({ index: children.length, items: kept.out });
    }
    if (next !== child) changed = true;
    children.push(next);
  }
  // Items that leave a table go into the nearest paragraph beside it. When none is there,
  // markers stay before the table, and reference runs go.
  for (const { index, items } of moved.reverse()) {
    const take = (item: OoxmlNode, atEnd: boolean) =>
      isParagraph(item) ? withItems(item, items, atEnd) : null;
    if (placeItems(children, index, items, take)) continue;
    children.splice(index, 0, ...items.filter((item) => item.kind !== 'run'));
  }
  return changed ? ({ ...node, children } as Element) : node;
}

/**
 * The part with the range markers and comment references of its deleted content moved beside
 * that content, or the same part when no deletion holds one.
 */
export function keepDeletedMarkers(part: OoxmlPart): OoxmlPart {
  const counts = countKeys(part.root as Element, new Map());
  const root = hoisted(part.root as Element, counts);
  return root === part.root ? part : { ...part, root: root as OoxmlPart['root'] };
}

const markerCounts = new WeakMap<Element, Map<string, number>>();

/** A start marker: it opens a range that an end marker with the same `w:id` closes. */
function isStartMarker(node: Element): boolean {
  if (node.kind === 'bookmarkStart' || node.kind === 'commentRangeStart') return true;
  return node.kind === 'generic' && node.localName === 'permStart';
}

/** The items that leave a node the compare writes as deleted or inserted whole. */
export interface EscapingItems {
  /** The node without the items. */
  readonly node: Element;
  /** Start markers, in document order: they go before the node. */
  readonly starts: readonly Element[];
  /** End markers, in document order: they go after the node. */
  readonly ends: readonly Element[];
  /**
   * Copies of comment reference runs (`w:r` with `w:commentReference`), in document order:
   * they go into a paragraph that both an accept and a reject keep.
   */
  readonly references: readonly Element[];
}

/**
 * The range markers in `node` whose partner is outside it within `root`, and the comment
 * references whose comment range is not all in `node`, with `node` without them. The compare
 * writes a table or row that only one document has as deleted or inserted, so a decision
 * removes it with every marker and reference it holds. Ones whose partner stays must then sit
 * outside it. A start goes before the node and an end after it, so that a reject or an accept
 * that keeps the node keeps the range around it. `moves` limits which items can move.
 */
export function escapingMarkers(node: Element, root: Element, moves: Moves = ALL): EscapingItems {
  let counts = markerCounts.get(root);
  if (!counts) markerCounts.set(root, (counts = countKeys(root, new Map(), true)));
  const inNode = countKeys(node, new Map(), true);
  const items: OoxmlNode[] = [];
  const rest = stripped(node, items, (item) => {
    if (!moves(item)) return false;
    const key = pairKey(item);
    if (key === undefined) return false;
    // A reference moves when its comment's range is not all in the node; one with no range
    // markers goes with the node.
    return inNode.get(key) !== counts.get(key);
  });
  const starts: Element[] = [];
  const ends: Element[] = [];
  const references: Element[] = [];
  for (const item of items as Element[]) {
    if (item.kind === 'run') references.push(item);
    else if (isStartMarker(item)) starts.push(item);
    else ends.push(item);
  }
  return { node: rest, starts, ends, references };
}
