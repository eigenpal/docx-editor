// A whole table that one author inserted or deleted is one review decision with the edits that
// touch it across a paragraph break, as text and paragraph marks already are
// (`review-paragraph-breaks.ts`). A paste of a paragraph and a table, or a deletion of a
// sentence and the table after it, is then one card, and one rejection restores the original
// text in one undo step.
//
// The joins follow document adjacency only:
// - Before the table: the paragraph mark of the sibling paragraph just before it, when that mark
//   is tracked in the same direction (w:pPr/w:rPr/w:ins, "Inserted Paragraph", CT_TrackChange,
//   ECMA-376 Part 1 §17.13.5.20; w:del, "Deleted Paragraph", §17.13.5.15). An untracked mark
//   is original content between the two edits, so they stay separate.
// - After the table: the edit that starts the sibling paragraph just after it, at offset 0
//   (w:ins or w:del on run content, CT_RunTrackChange, §§17.13.5.18, 17.13.5.14, or that
//   paragraph's own tracked mark when it is empty).
// - The table (w:tbl, CT_Tbl, §17.4.37) counts only when every one of its rows (w:tr, CT_Row,
//   §17.4.78) carries one tracked row marker in that direction (w:trPr/w:ins, "Inserted Table
//   Row", §17.13.5.17; w:trPr/w:del, "Deleted Table Row", §17.13.5.12) by that author, and one
//   review decision owns all of those markers (`review-table-groups.ts`).
//
// The standard does not group revisions: §17.13.5.17 states that a row marker implies nothing
// about the row's cells. This is a review presentation rule. Each joined site keeps its own
// revision id, so resolution still decides every site, all in one transaction.

import { WML_NAMESPACE_URI, type OoxmlNode, type OoxmlPart } from '../package/ooxml-tree.ts';
import {
  holdsStructuralChange,
  registerRevisionSiteNodeIds,
  revisionSiteNodeIdsOf,
  type ReviewRevisionItem,
} from './review-items.ts';
import { parentNodeOf } from '../package/ooxml-edit.ts';
import { ancestorIdsOf } from './node-ancestors.ts';
import { isInertMarker } from './revision-marker-content.ts';
import { tableChildren } from './revision-table-children.ts';
import { breakInTableOrder } from './review-paragraph-breaks.ts';
import { sameCard } from './review-item-identity.ts';
import { textUnder } from './review-text.ts';

type Direction = 'ins' | 'del';

const isW = (node: OoxmlNode | undefined, name: string): boolean =>
  !!node &&
  node.kind !== 'textValue' &&
  node.namespaceUri === WML_NAMESPACE_URI &&
  node.localName === name;

const authorOf = (node: OoxmlNode): string | undefined =>
  node.kind === 'textValue'
    ? undefined
    : node.attributes.find((a) => a.namespaceUri === WML_NAMESPACE_URI && a.localName === 'author')
        ?.value;

/** The one tracked `w:ins` or `w:del` under `w:pPr/w:rPr` or `w:trPr`, or undefined. */
function trackedMarker(properties: OoxmlNode | undefined): OoxmlNode | undefined {
  if (!properties || properties.kind === 'textValue') return undefined;
  const markers = properties.children.filter((child) => isW(child, 'ins') || isW(child, 'del'));
  return markers.length === 1 ? markers[0] : undefined;
}

function paragraphMarkMarker(paragraph: OoxmlNode): OoxmlNode | undefined {
  if (paragraph.kind === 'textValue') return undefined;
  const properties = paragraph.children.find((child) => isW(child, 'pPr'));
  if (!properties || properties.kind === 'textValue') return undefined;
  return trackedMarker(properties.children.find((child) => isW(child, 'rPr')));
}

/**
 * The tracked change a paragraph starts with, which can join a table before it: its first
 * content after w:pPr and range markers when that is a w:ins or w:del (CT_RunTrackChange,
 * §§17.13.5.18, 17.13.5.14), or, with no content, its tracked mark (§§17.13.5.20, 17.13.5.15).
 * An unchanged complex field character (w:fldChar, CT_FldChar, §17.16.18) measures no offset
 * but still separates decisions, so a change after one stays apart. The incremental review
 * paths ask the same (`review-patch.ts`).
 */
export function leadingRevision(paragraph: OoxmlNode): OoxmlNode | undefined {
  if (paragraph.kind === 'textValue') return undefined;
  for (const child of paragraph.children) {
    if (child.kind === 'textValue' || isW(child, 'pPr') || isInertMarker(child)) continue;
    return isW(child, 'ins') || isW(child, 'del') ? child : undefined;
  }
  return paragraphMarkMarker(paragraph);
}

/** The direction and author every row of `table` is tracked with, or undefined. */
function wholeTableChange(
  table: OoxmlNode
): { direction: Direction; author: string; markers: string[] } | undefined {
  if (table.kind !== 'table') return undefined;
  const rows = tableChildren(table, 'tableRow');
  if (rows.length === 0) return undefined;
  let direction: Direction | undefined;
  let author: string | undefined;
  const markers: string[] = [];
  for (const row of rows) {
    const marker = trackedMarker(row.children.find((child) => isW(child, 'trPr')));
    const rowAuthor = marker ? authorOf(marker) : undefined;
    if (!marker || marker.kind === 'textValue' || rowAuthor === undefined) return undefined;
    const rowDirection = marker.localName as Direction;
    if ((direction ?? rowDirection) !== rowDirection || (author ?? rowAuthor) !== rowAuthor)
      return undefined;
    direction = rowDirection;
    author = rowAuthor;
    markers.push(marker.id);
  }
  return direction && author !== undefined ? { direction, author, markers } : undefined;
}

/**
 * Whether the change `paragraph` starts with (`leadingRevision`) has the author and direction
 * every row of `table` is tracked with, so it can join the table's decision. The incremental
 * review paths read only these markers (`review-patch.ts`).
 */
export function joinsTable(table: OoxmlNode, paragraph: OoxmlNode): boolean {
  const leading = leadingRevision(paragraph);
  if (!leading || leading.kind === 'textValue') return false;
  const change = wholeTableChange(table);
  return (
    change !== undefined &&
    leading.localName === change.direction &&
    authorOf(leading) === change.author
  );
}

/** Whether `id` sits at or below the node `ancestor`. */
function isInside(part: OoxmlPart, id: string, ancestor: string): boolean {
  for (let node = parentNodeOf(part, id); node; node = parentNodeOf(part, node.id)) {
    if (node.id === ancestor) return true;
  }
  return false;
}

function directionOf(item: ReviewRevisionItem): Direction | undefined {
  if (item.revisionKind === 'insert') return 'ins';
  if (item.revisionKind === 'delete') return 'del';
  if (item.revisionKind === 'paragraphMark') {
    if (item.markDirection === 'insert') return 'ins';
    if (item.markDirection === 'delete') return 'del';
  }
  if (item.revisionKind === 'structural') {
    if (item.structuralChanges?.every((change) => change === 'rowInsert')) return 'ins';
    if (item.structuralChanges?.every((change) => change === 'rowDelete')) return 'del';
  }
  return undefined;
}

export function mergeTableBoundaryEdits(
  items: readonly ReviewRevisionItem[],
  part: OoxmlPart,
  order: ReadonlyMap<string, number>,
  /**
   * The container an item sits in, as the paragraph break merge reads it: a content control,
   * hyperlink or simple field keeps its edits apart from the edits outside it.
   */
  containerOf: (item: ReviewRevisionItem) => string,
  /** The container of one site, such as a paragraph mark or a row marker. */
  siteContainerOf: (siteId: string) => string
): readonly ReviewRevisionItem[] {
  const tables = items.filter((item) => directionOf(item) && item.revisionKind === 'structural');
  if (tables.length === 0) return items;
  // Only a table holding a row decision can join, so the walk keeps to its ancestors.
  const reached = ancestorIdsOf(
    part,
    tables.flatMap((item) => revisionSiteNodeIdsOf(item))
  );
  const ownerOfSite = new Map<string, number>();
  items.forEach((item, index) => {
    for (const id of revisionSiteNodeIdsOf(item)) ownerOfSite.set(id, index);
  });
  /** Items with a range that starts at the beginning of a paragraph, by paragraph id. */
  const startsAt = new Map<string, number[]>();
  items.forEach((item, index) => {
    for (const range of item.ranges) {
      if (range.start.offset !== 0) continue;
      const bucket = startsAt.get(range.start.paragraphId);
      if (bucket) bucket.push(index);
      else startsAt.set(range.start.paragraphId, [index]);
    }
  });
  /**
   * Whether the decision's preview is its rows' text: each paragraph of the rows on one line,
   * as a tracked row's card shows it (`review-table-groups.ts`), so a nested table's
   * paragraphs belong to that table's own rows. A row-end marker alone (w:trPr/w:ins,
   * §17.13.5.17) makes a card that shows none of the row's text; joined with other text, its
   * rejection would remove text the card never showed.
   */
  const showsEveryParagraph = (item: ReviewRevisionItem, table: OoxmlNode): boolean => {
    const lines: string[] = [];
    const walk = (node: OoxmlNode, depth: number): void => {
      if (node.kind === 'textValue' || depth > 64 || node.kind === 'table') return;
      if (node.kind === 'paragraph') {
        lines.push(textUnder(node));
        return;
      }
      for (const child of node.children) walk(child, depth + 1);
    };
    if (table.kind !== 'textValue') for (const child of table.children) walk(child, 1);
    return lines.join('\n') === item.text;
  };
  interface WholeTable {
    readonly id: string;
    readonly item: number;
    readonly direction: Direction;
    readonly author: string;
    readonly container: string;
  }
  /**
   * The decision that is exactly this table: it owns every row marker and nothing outside the
   * table. A nested table whose rows an enclosing row decision owns, or a row-end marker that
   * joined text after the table, is not one.
   */
  const wholeTables = new Map<string, WholeTable | null>();
  const wholeTable = (table: OoxmlNode): WholeTable | null => {
    const known = wholeTables.get(table.id);
    if (known !== undefined) return known;
    let found: WholeTable | null = null;
    const change = wholeTableChange(table);
    const owner = change ? ownerOfSite.get(change.markers[0]!) : undefined;
    const item = owner === undefined ? undefined : items[owner];
    if (
      change &&
      owner !== undefined &&
      item &&
      item.revisionKind === 'structural' &&
      !item.readOnly &&
      item.author === change.author &&
      directionOf(item) === change.direction &&
      change.markers.every((id) => ownerOfSite.get(id) === owner) &&
      revisionSiteNodeIdsOf(item).every((id) => isInside(part, id, table.id)) &&
      showsEveryParagraph(item, table)
    ) {
      found = {
        id: table.id,
        item: owner,
        direction: change.direction,
        author: change.author,
        container: siteContainerOf(change.markers[0]!),
      };
    }
    wholeTables.set(table.id, found);
    return found;
  };
  /** The first and last paragraph an item's ranges reach, in document order. */
  const reachOf = (item: ReviewRevisionItem): readonly [number, number] | null => {
    let first = Infinity;
    let last = -Infinity;
    for (const range of item.ranges) {
      for (const id of [range.start.paragraphId, range.end.paragraphId]) {
        const at = order.get(id);
        if (at === undefined) return null;
        if (at < first) first = at;
        if (at > last) last = at;
      }
    }
    return first <= last ? [first, last] : null;
  };
  /**
   * Text or a paragraph mark of the table's author and direction, in the table's container, on
   * one side of the table only. A revision identity reused on both sides (w:id, which
   * §17.13.5.18 makes unique in the document) would interleave the joined preview with the
   * table's rows, so it stays apart.
   */
  const joinable = (
    index: number | undefined,
    table: WholeTable,
    side: 'before' | 'after'
  ): boolean => {
    if (index === undefined || index === table.item) return false;
    const item = items[index]!;
    const reach = reachOf(item);
    const rows = reachOf(items[table.item]!);
    if (!reach || !rows) return false;
    if (side === 'before' ? reach[1] >= rows[0] : reach[0] <= rows[1]) return false;
    return (
      !item.readOnly &&
      item.revisionKind !== 'structural' &&
      item.author === table.author &&
      directionOf(item) === table.direction &&
      containerOf(item) === table.container &&
      // One revision identity that also reaches into the table stays apart, as the row
      // grouping keeps it (`review-table-groups.ts`).
      !revisionSiteNodeIdsOf(item).some((id) => isInside(part, id, table.id))
    );
  };
  const leadsParagraph = (paragraph: OoxmlNode, item: ReviewRevisionItem): boolean => {
    const leading = leadingRevision(paragraph);
    return leading !== undefined && revisionSiteNodeIdsOf(item).includes(leading.id);
  };
  const parent = items.map((_, index) => index);
  const find = (index: number): number => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]!]!;
      index = parent[index]!;
    }
    return index;
  };
  let joined = false;
  const join = (a: number, b: number): void => {
    if (items[a]!.nesting !== items[b]!.nesting) return;
    parent[find(b)] = find(a);
    joined = true;
  };
  const visit = (node: OoxmlNode, depth: number): void => {
    if (node.kind === 'textValue' || depth > 64 || !reached.has(node.id)) return;
    const children = node.children;
    for (let index = 0; index < children.length; index++) {
      const child = children[index]!;
      visit(child, depth + 1);
      const table = child.kind === 'table' ? wholeTable(child) : null;
      if (!table) continue;
      let before = index - 1;
      while (before >= 0 && isInertMarker(children[before]!)) before--;
      const previous = children[before];
      if (previous?.kind === 'paragraph') {
        const mark = paragraphMarkMarker(previous);
        if (
          mark &&
          mark.kind !== 'textValue' &&
          mark.localName === table.direction &&
          authorOf(mark) === table.author &&
          siteContainerOf(mark.id) === table.container
        ) {
          const owner = ownerOfSite.get(mark.id);
          if (joinable(owner, table, 'before')) join(table.item, owner!);
        }
      }
      let after = index + 1;
      while (after < children.length && isInertMarker(children[after]!)) after++;
      const next = children[after];
      if (next?.kind === 'paragraph') {
        for (const owner of startsAt.get(next.id) ?? []) {
          if (joinable(owner, table, 'after') && leadsParagraph(next, items[owner]!))
            join(table.item, owner);
        }
      } else if (next?.kind === 'table') {
        // Two whole tables with nothing between them are one stretch of the same edit.
        const following = wholeTable(next);
        if (
          following &&
          following.item !== table.item &&
          following.author === table.author &&
          following.direction === table.direction &&
          following.container === table.container
        )
          join(table.item, following.item);
      }
    }
  };
  visit(part.root, 0);
  if (!joined) return items;
  const groups = new Map<number, number[]>();
  items.forEach((_, index) => {
    const root = find(index);
    const group = groups.get(root);
    if (group) group.push(index);
    else groups.set(root, [index]);
  });
  const rank = (item: ReviewRevisionItem): number => {
    const first = item.ranges[0];
    return first ? (order.get(first.start.paragraphId) ?? 0) : 0;
  };
  const out: ReviewRevisionItem[] = [];
  const emitted = new Set<number>();
  items.forEach((_, index) => {
    const root = find(index);
    if (emitted.has(root)) return;
    emitted.add(root);
    const members = groups.get(root)!.map((member) => items[member]!);
    out.push(members.length === 1 ? members[0]! : joinedDecision(members, order, rank));
  });
  return out;
}

/** One decision a joined decision holds, and where its text starts in the joined preview. */
export interface JoinedMember {
  readonly offset: number;
  readonly item: ReviewRevisionItem;
}

/** Each joined decision's members, so typing can update one member's text in place. */
const joinedMembers = new WeakMap<object, readonly JoinedMember[]>();

/** The members of a decision `mergeTableBoundaryEdits` joined, in preview order. */
export function joinedMembersOf(item: object): readonly JoinedMember[] | undefined {
  return joinedMembers.get(item);
}

/** Give a copy of a decision the members the decision had, if it had any. Answers the copy. */
export function carryJoinedMembers<T extends object>(from: object, copy: T): T {
  const members = joinedMembers.get(from);
  if (members) joinedMembers.set(copy, members);
  return copy;
}

/** Record a joined decision's members on a new copy of it. Answers the copy. */
export function registerJoinedMembers<T extends object>(
  item: T,
  members: readonly JoinedMember[]
): T {
  joinedMembers.set(item, members);
  return item;
}

/**
 * The preview of joined decisions in preview order, and where each one's text starts. The
 * table's text is its rows' paragraphs. A row end is a break, so a line separates it from the
 * text after the table, as a paragraph mark separates two paragraphs. Typing that changes a
 * member's text builds the preview again here (`review-text-change.ts`).
 */
export function joinedText(ordered: readonly ReviewRevisionItem[]): {
  readonly text: string;
  readonly layout: JoinedMember[];
} {
  let text = '';
  const layout: JoinedMember[] = [];
  for (const [index, item] of ordered.entries()) {
    const previous = ordered[index - 1];
    if (
      previous &&
      text.length > 0 &&
      !text.endsWith('\n') &&
      (previous.revisionKind === 'structural' || item.revisionKind === 'structural')
    )
      text += '\n';
    layout.push({ offset: text.length, item });
    text += item.text;
  }
  return { text, layout };
}

/**
 * A local read can refresh one member beside a table, including a paragraph between
 * two tables. A row marker anchored to a cell paragraph belongs to the row instead.
 */
function paragraphMember(members: readonly JoinedMember[], paragraphId: string): number {
  return members.findIndex(
    ({ item }) =>
      !holdsStructuralChange(item) &&
      item.ranges.length > 0 &&
      item.ranges.every(
        ({ start, end }) => start.paragraphId === paragraphId && end.paragraphId === paragraphId
      )
  );
}

/**
 * The member before a table must still own its paragraph mark (CT_TrackChange,
 * ECMA-376 Part 1 §§17.13.5.20, 17.13.5.15). After a table it must own the first
 * w:ins or w:del (CT_RunTrackChange, §§17.13.5.18, 17.13.5.14). A text edit changes
 * no neighboring row. Verify each edge the full grouping used for this paragraph.
 */
export function ownsTableBoundary(
  item: ReviewRevisionItem,
  paragraph: OoxmlNode,
  followsTable: boolean
): boolean {
  const members = joinedMembersOf(item);
  if (!members) return false;
  const index = paragraphMember(members, paragraph.id);
  const after = index > 0;
  if (index < 0 || after !== followsTable) return false;
  const sites = revisionSiteNodeIdsOf(members[index]!.item);
  const owns = (node: OoxmlNode | undefined) => !!node && sites.includes(node.id);
  return (
    (!followsTable || owns(leadingRevision(paragraph))) &&
    (index === members.length - 1 || owns(paragraphMarkMarker(paragraph)))
  );
}

/**
 * A paragraph walk sees the member as a separate decision. Keep the table group only
 * when the member's sites, order, nesting, and ownership match the cached decision.
 */
export function patchTableMember(
  item: ReviewRevisionItem,
  local: readonly ReviewRevisionItem[],
  paragraphId: string,
  order: ReadonlyMap<string, number>
): { member: ReviewRevisionItem; group: ReviewRevisionItem } | null {
  const members = joinedMembersOf(item);
  if (!members) return null;
  const index = paragraphMember(members, paragraphId);
  if (index < 0) return null;
  const old = members[index]!.item;
  let member: ReviewRevisionItem | undefined;
  let ordered: ReviewRevisionItem | undefined;
  for (const candidate of local) {
    const decision = breakInTableOrder(candidate, order);
    if (decision.id !== old.id) continue;
    member = candidate;
    ordered = decision;
    break;
  }
  if (!member || !ordered) return null;
  if (sameCard(old, ordered)) return { member, group: item };
  if (
    (index > 0 && member.ranges[0]?.start.offset !== 0) ||
    member.ranges.length !== old.ranges.length ||
    member.ranges.some(
      ({ start, end, partName }, at) =>
        start.paragraphId !== paragraphId ||
        end.paragraphId !== paragraphId ||
        partName !== old.ranges[at]!.partName
    )
  )
    return null;
  const updated = registerRevisionSiteNodeIds(
    { ...old, text: member.text, ranges: member.ranges },
    revisionSiteNodeIdsOf(old)
  );
  if (!sameCard(updated, ordered)) return null;

  // Replace only this paragraph's ranges. Preserve the other paragraphs, reply links
  // and site IDs. Keep the range order used by joinedDecision.
  const localRanges = [...member.ranges].sort((a, b) => a.start.offset - b.start.offset);
  let at = 0;
  const ranges = item.ranges.map((range) =>
    range.start.paragraphId === paragraphId ? localRanges[at++]! : range
  );
  if (at !== localRanges.length) return null;
  const parts = members.map(({ item }) => item);
  parts[index] = ordered;
  const { text, layout } = joinedText(parts);
  const group = registerJoinedMembers(
    registerRevisionSiteNodeIds({ ...item, ranges, text }, revisionSiteNodeIdsOf(item)),
    layout
  );
  return { member, group };
}

function joinedDecision(
  members: readonly ReviewRevisionItem[],
  order: ReadonlyMap<string, number>,
  rank: (item: ReviewRevisionItem) => number
): ReviewRevisionItem {
  const ordered = [...members].sort((a, b) => rank(a) - rank(b));
  const first = ordered[0]!;
  const direction = directionOf(first);
  const content = ordered.find(
    (item) => item.revisionKind === 'insert' || item.revisionKind === 'delete'
  );
  const { text, layout } = joinedText(ordered);
  const structuralChanges = [...new Set(ordered.flatMap((item) => item.structuralChanges ?? []))];
  const ranges = ordered
    .flatMap((item) => item.ranges)
    .sort(
      (a, b) =>
        (order.get(a.start.paragraphId) ?? 0) - (order.get(b.start.paragraphId) ?? 0) ||
        a.start.offset - b.start.offset
    );
  const addresses = [
    ...new Map(
      ordered.flatMap((item) => item.addresses).map((address) => [JSON.stringify(address), address])
    ).values(),
  ];
  const joined = registerRevisionSiteNodeIds(
    {
      ...first,
      id: ordered.map((item) => item.id).join('+'),
      revisionKind: content?.revisionKind ?? (direction === 'del' ? 'delete' : 'insert'),
      markDirection: undefined,
      ...(structuralChanges.length ? { structuralChanges } : {}),
      addresses,
      ranges,
      text,
      nesting: Math.min(...ordered.map((item) => item.nesting)),
    },
    ordered.flatMap((item) => revisionSiteNodeIdsOf(item))
  );
  return registerJoinedMembers(joined, layout);
}
