// A run formatting change and the same change on the paragraph mark it reaches are one review
// decision. So is the mark's change and the same change at the start of the next paragraph.
// Keep every site so that one accept or reject resolves the whole group.
import type { OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import {
  registerRevisionSiteNodeIds,
  revisionSiteNodeIdsOf,
  type ReviewRevisionItem,
} from './review-items.ts';
import { followingSiblingParagraphs } from './review-paragraph-breaks.ts';
import { createRunFormattingSignature } from './review-run-format-groups.ts';
import { isInertMarker } from './revision-marker-content.ts';
import type { RevisionSite } from './tree-op-revisions.ts';

const isBlock = (node: OoxmlNode): boolean =>
  node.kind === 'paragraph' || node.kind === 'table' || isWrapper(node);
const blocksOf = (node: OoxmlNode | undefined): readonly OoxmlNode[] =>
  !node || node.kind === 'textValue' ? [] : node.children.filter(isBlock);
const isWrapper = (node: OoxmlNode): boolean =>
  node.kind === 'generic' && ['sdt', 'customXml'].includes(node.localName);
/** The first row or cell, unless a content control or custom XML wraps the first one. */
const firstOfKind = (node: OoxmlNode | undefined, kind: OoxmlNode['kind']) => {
  if (!node || node.kind === 'textValue') return undefined;
  const first = node.children.find((c) => c.kind === kind || isWrapper(c));
  return first?.kind === kind ? first : undefined;
};
/** A cell's first block, when that block is a paragraph. */
function firstParagraphOf(cell: OoxmlNode | undefined): string | undefined {
  const first = blocksOf(cell)[0];
  return first?.kind === 'paragraph' ? first.id : undefined;
}

/**
 * Where a formatting change at a paragraph mark continues. The next sibling paragraph; the
 * first cell of a table that follows the paragraph; and from a cell's last paragraph, the next
 * cell of the same row. A row's last cell and a table's last row end the change.
 */
export function followingFormattingParagraphs(part: OoxmlPart): ReadonlyMap<string, string> {
  const known = followingByRoot.get(part.root);
  if (known) return known;
  const following = new Map(followingSiblingParagraphs(part));
  // Block containers only: paragraphs hold no blocks of this story.
  const visit = (node: OoxmlNode, depth: number): void => {
    if (node.kind === 'textValue' || node.kind === 'paragraph' || depth > 64) return;
    if (node.kind === 'tableRow') {
      // Wrapped cells keep their own decisions rather than joining the wrong neighbour.
      const cells = node.children.some(isWrapper)
        ? []
        : node.children.filter((child) => child.kind === 'tableCell');
      cells.forEach((cell, index) => {
        const last = blocksOf(cell).at(-1);
        const target = firstParagraphOf(cells[index + 1]);
        if (last?.kind === 'paragraph' && target) following.set(last.id, target);
      });
    } else {
      // The table must follow the paragraph directly; only position markers may sit between.
      const siblings = node.children.filter(
        (child) => child.kind !== 'textValue' && !isInertMarker(child)
      );
      siblings.forEach((block, index) => {
        const next = siblings[index + 1];
        if (block.kind !== 'paragraph' || next?.kind !== 'table') return;
        const target = firstParagraphOf(firstOfKind(firstOfKind(next, 'tableRow'), 'tableCell'));
        if (target) following.set(block.id, target);
      });
    }
    for (const child of node.children) visit(child, depth + 1);
  };
  visit(part.root, 0);
  followingByRoot.set(part.root, following);
  return following;
}
const followingByRoot = new WeakMap<OoxmlNode, ReadonlyMap<string, string>>();

export function mergeParagraphMarkFormatting(
  items: readonly ReviewRevisionItem[],
  part: OoxmlPart,
  sites: readonly RevisionSite[],
  order: ReadonlyMap<string, number>,
  runSignatures: ReadonlyMap<string, string>
): readonly ReviewRevisionItem[] {
  // Most documents hold no formatting change on a paragraph mark: skip the signature pass.
  if (!sites.some((site) => site.paragraphMark && site.node.localName === 'rPrChange'))
    return items;
  const runFormattingSignature = createRunFormattingSignature(true);
  // w:rPrChange on a paragraph mark and on a run (CT_ParaRPrChange and
  // CT_RPrChange, ECMA-376 Part 1 §§17.13.5.30, 17.13.5.31) can describe
  // the same change. A group must agree on every site and its author.
  const byId = new Map<string, RevisionSite>();
  for (const site of sites) byId.set(site.node.id, site);
  const signatureOf = (item: ReviewRevisionItem) => {
    if (item.readOnly || item.revisionKind !== 'format' || item.formattingKind !== 'rPrChange')
      return;
    let signature: string | undefined;
    let mark: boolean | undefined;
    for (const id of revisionSiteNodeIdsOf(item)) {
      const site = byId.get(id);
      if (!site || (mark !== undefined && mark !== !!site.paragraphMark)) return;
      mark = !!site.paragraphMark;
      const change = mark ? runFormattingSignature(site) : runSignatures.get(id);
      if (change === undefined || (signature !== undefined && signature !== change)) return;
      signature = change;
    }
    if (signature === undefined || (mark && item.ranges.length !== 1)) return;
    for (const { start, end } of item.ranges) {
      // A paragraph outside the story order, such as a text box's, keeps its own card.
      if (start.paragraphId !== end.paragraphId || !order.has(start.paragraphId)) return;
    }
    return { signature, mark };
  };
  const eligible = items.map(signatureOf);
  if (!eligible.some((entry) => entry?.mark)) return items;
  const following = followingFormattingParagraphs(part);
  const parent = items.map((_, index) => index);
  const find = (index: number): number => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]!]!;
      index = parent[index]!;
    }
    return index;
  };
  // Look up only the two boundaries each mark can join. Indexing both
  // ends of every run would copy long property signatures for interior text.
  type Boundaries = Map<string, Map<number, Map<string, number[]>>>;
  const starts: Boundaries = new Map();
  const ends: Boundaries = new Map();
  // XML authors cannot contain NUL. The signature is a JSON string.
  const keyOf = (index: number) => `${items[index]!.author}\u0000${eligible[index]!.signature}`;
  const add = (map: Boundaries, paragraph: string, offset: number, index: number) => {
    let offsets = map.get(paragraph);
    if (!offsets) map.set(paragraph, (offsets = new Map()));
    let keys = offsets.get(offset);
    if (!keys) offsets.set(offset, (keys = new Map()));
    const key = keyOf(index);
    const bucket = keys.get(key);
    if (bucket) bucket.push(index);
    else keys.set(key, [index]);
  };
  eligible.forEach((entry, index) => {
    if (!entry?.mark) return;
    const { start } = items[index]!.ranges[0]!;
    add(ends, start.paragraphId, start.offset, index);
    const next = following.get(start.paragraphId);
    if (next !== undefined) add(starts, next, 0, index);
  });
  const joined = new Set<number>();
  const join = (index: number, keys: Map<string, number[]> | undefined) => {
    const marks = keys?.get(keyOf(index));
    if (!marks) return;
    for (const mark of marks) {
      if (mark === index) continue;
      parent[find(index)] = find(mark);
      joined.add(mark);
      joined.add(index);
    }
  };
  eligible.forEach((entry, index) => {
    if (!entry) return;
    for (const { start, end } of items[index]!.ranges) {
      if (start.offset === 0) join(index, starts.get(start.paragraphId)?.get(0));
      join(index, ends.get(end.paragraphId)?.get(end.offset));
    }
  });
  if (!joined.size) return items;
  const groups = new Map<number, number[]>();
  items.forEach((_, index) => {
    if (!joined.has(index)) return;
    const root = find(index);
    const group = groups.get(root);
    if (group) group.push(index);
    else groups.set(root, [index]);
  });
  const rank = (item: ReviewRevisionItem): [number, number] => {
    const start = item.ranges[0]!.start;
    // A paragraph outside the story order, such as a text box paragraph, sorts last.
    return [order.get(start.paragraphId) ?? Number.MAX_SAFE_INTEGER, start.offset];
  };
  const merged = new Map<number, ReviewRevisionItem>();
  const consumed = new Set<number>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const members = group
      .map((index) => items[index]!)
      .sort((a, b) => rank(a)[0] - rank(b)[0] || rank(a)[1] - rank(b)[1]);
    const first = members[0]!;
    const addresses = [
      ...new Map(
        members
          .flatMap((item) => item.addresses)
          .map((address) => [
            JSON.stringify([address.id, address.author, address.date ?? null]),
            address,
          ])
      ).values(),
    ];
    // The card takes the place of its earliest member in the queue.
    const host = group.find((index) => items[index] === first)!;
    merged.set(
      host,
      registerRevisionSiteNodeIds(
        {
          ...first,
          addresses,
          ranges: members.flatMap((item) => item.ranges),
          text: members.map((item) => item.text).join(''),
        },
        members.flatMap(revisionSiteNodeIdsOf)
      )
    );
    for (const index of group) if (index !== host) consumed.add(index);
  }
  if (!merged.size) return items;
  return items.flatMap((item, index) => (consumed.has(index) ? [] : [merged.get(index) ?? item]));
}
