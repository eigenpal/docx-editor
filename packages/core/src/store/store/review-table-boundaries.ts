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

import {
  WML_NAMESPACE_URI,
  type OoxmlNode,
  type OoxmlPart,
  type OoxmlTableNode,
} from '../package/ooxml-tree.ts';
import {
  holdsStructuralChange,
  registerRevisionSiteNodeIds,
  revisionSiteNodeIdsOf,
  type ReviewRevisionItem,
} from './review-items.ts';
import { findNode, parentNodeOf } from '../package/ooxml-edit.ts';
import { contentControlsIn, controlAccessProperties } from '../package/content-control-nodes.ts';
import { ancestorIdsOf } from './node-ancestors.ts';
import { isInertMarker } from './revision-marker-content.ts';
import { tableChildren } from './revision-table-children.ts';
import { retainsNestedTable } from './revision-table-preserve-nested.ts';
import { rowLevelChildren } from './review-table-groups.ts';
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

interface TableChange {
  readonly direction: Direction;
  readonly author: string;
  readonly markers: readonly string[];
}

// The full queue and a local edit beside the table must use the same answer. The
// table is immutable. Editing a cell or changing a lock replaces it, so a keystroke
// in the next paragraph never rescans unchanged rows, controls, or nested tables.
const tableChanges = new WeakMap<OoxmlTableNode, TableChange | null>();
function wholeTableChange(table: OoxmlNode): TableChange | undefined {
  if (table.kind !== 'table') return undefined;
  const cached = tableChanges.get(table);
  if (cached !== undefined) return cached ?? undefined;
  const change = readTableChange(table);
  tableChanges.set(table, change ?? null);
  return change;
}

// A row w:sdt (CT_SdtRow, ECMA-376 Part 1 §17.5.2.30) separates its markers from
// outside text. A control on a cell, block, or run (CT_SdtCell, CT_SdtBlock,
// CT_SdtRun, §§17.5.2.32, 17.5.2.29, 17.5.2.31) can also prevent removal through
// w:lock (CT_Lock, §17.5.2.23) or w:dataBinding (CT_DataBinding, §17.5.2.6).
function separatesDecision(node: OoxmlNode): boolean {
  for (const { node: control } of contentControlsIn(node)) {
    const properties = controlAccessProperties(control);
    if (
      properties.lock !== 'unlocked' ||
      properties.dataBinding ||
      (node.kind === 'table' && tableChildren(control, 'tableRow').length)
    )
      return true;
  }
  return false;
}

// A w:ins or w:del (CT_RunTrackChange, §§17.13.5.18, 17.13.5.14) can itself
// contain a locked control. Check every site in the adjacent decision.
function protectedEdit(part: OoxmlPart, item: ReviewRevisionItem): boolean {
  return revisionSiteNodeIdsOf(item).some((id) => {
    const site = findNode(part, id);
    return !site || separatesDecision(site);
  });
}

/** Only combine adjacent text with rows that the same decision can remove. */
function readTableChange(table: OoxmlTableNode): TableChange | undefined {
  // Use the row grouping order. Even a w:bookmarkStart (CT_Bookmark, §17.13.6.2)
  // between rows separates two decisions. A marker outside the rows does not.
  const rows = rowLevelChildren(table);
  let ended = false;
  let direction: Direction | undefined;
  let author: string | undefined;
  const markers: string[] = [];
  for (const row of rows) {
    if (row.kind !== 'tableRow') {
      if (markers.length) ended = true;
      continue;
    }
    if (ended) return undefined;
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
  if (!direction || author === undefined || separatesDecision(table)) return undefined;
  // Use the resolver's rule for a nested w:tbl (CT_Tbl, §17.4.37) that must stay.
  const remove = direction === 'ins' ? 'reject' : 'accept';
  if (rows.some((row) => row.kind === 'tableRow' && retainsNestedTable(row, remove)))
    return undefined;
  return { direction, author, markers };
}

/** The next sibling in either direction, past range markers. */
function adjacentBlock(children: readonly OoxmlNode[], index: number, step: 1 | -1) {
  let at = index + step;
  while (at >= 0 && at < children.length && isInertMarker(children[at]!)) at += step;
  return children[at];
}

/**
 * Which edges of a fresh local decision can join the neighboring tables? A new
 * character can detach the paragraph mark from a locked edit and expose the mark
 * to the next table. Check both edges even when the cached decision owned neither.
 */
export function adjacentTableEdges(
  part: OoxmlPart,
  paragraph: OoxmlNode,
  revisions?: readonly ReviewRevisionItem[]
): { leading: boolean; mark: boolean } {
  const owner = parentNodeOf(part, paragraph.id);
  if (!owner) return { leading: false, mark: false };
  const index = owner.children.findIndex((child) => child.id === paragraph.id);
  const joins = (step: 1 | -1): boolean => {
    const table = adjacentBlock(owner.children, index, step);
    if (table?.kind !== 'table') return false;
    const site = step === -1 ? leadingRevision(paragraph) : paragraphMarkMarker(paragraph);
    if (!site || site.kind === 'textValue') return false;
    const change = wholeTableChange(table);
    if (!change || site.localName !== change.direction || authorOf(site) !== change.author)
      return false;
    // Without a fresh paragraph read, conservatively allow for a possible join.
    if (!revisions) return true;
    const member = revisions.find((item) => revisionSiteNodeIdsOf(item).includes(site.id));
    return !member || !protectedEdit(part, member);
  };
  return { leading: joins(-1), mark: joins(1) };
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
    const container = siteContainerOf(table.id);
    if (
      change &&
      owner !== undefined &&
      item &&
      item.revisionKind === 'structural' &&
      !item.readOnly &&
      item.author === change.author &&
      directionOf(item) === change.direction &&
      change.markers.every(
        (id) => ownerOfSite.get(id) === owner && siteContainerOf(id) === container
      ) &&
      revisionSiteNodeIdsOf(item).every((id) => isInside(part, id, table.id)) &&
      showsEveryParagraph(item, table)
    ) {
      found = {
        id: table.id,
        item: owner,
        direction: change.direction,
        author: change.author,
        container,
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
      !protectedEdit(part, item) &&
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
      const previous = adjacentBlock(children, index, -1);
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
      const next = adjacentBlock(children, index, 1);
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

/** Each joined decision's members, so typing can update one member's text in place. */
const joinedMembers = new WeakMap<object, readonly ReviewRevisionItem[]>();

/** The members of a decision `mergeTableBoundaryEdits` joined, in preview order. */
export function joinedMembersOf(item: object): readonly ReviewRevisionItem[] | undefined {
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
  members: readonly ReviewRevisionItem[]
): T {
  joinedMembers.set(item, members);
  return item;
}

/**
 * Rebuild the joined preview. A row end separates the table from adjacent text,
 * as a paragraph mark separates two paragraphs. A member can already end in a break.
 */
export function joinedText(ordered: readonly ReviewRevisionItem[]): string {
  let text = '';
  for (const [index, item] of ordered.entries()) {
    const previous = ordered[index - 1];
    if (
      previous &&
      text.length > 0 &&
      !text.endsWith('\n') &&
      (previous.revisionKind === 'structural' || item.revisionKind === 'structural')
    )
      text += '\n';
    text += item.text;
  }
  return text;
}

/**
 * A local read can refresh one member beside a table, including a paragraph between
 * two tables. A row marker anchored to a cell paragraph belongs to the row instead.
 */
function paragraphMember(members: readonly ReviewRevisionItem[], paragraphId: string): number {
  return members.findIndex(
    (item) =>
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
export function tableEdgesOf(
  item: ReviewRevisionItem,
  paragraph: OoxmlNode
): { leading: boolean; mark: boolean } | null {
  const members = joinedMembersOf(item);
  if (!members) return null;
  const index = paragraphMember(members, paragraph.id);
  if (index < 0) return null;
  const leading = index > 0;
  const mark = index < members.length - 1;
  const sites = revisionSiteNodeIdsOf(members[index]!);
  const owns = (node: OoxmlNode | undefined) => !!node && sites.includes(node.id);
  if (leading && !owns(leadingRevision(paragraph))) return null;
  if (mark && !owns(paragraphMarkMarker(paragraph))) return null;
  return { leading, mark };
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
  const old = members[index]!;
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
  const parts = [...members];
  parts[index] = ordered;
  const text = joinedText(parts);
  const group = registerJoinedMembers(
    registerRevisionSiteNodeIds({ ...item, ranges, text }, revisionSiteNodeIdsOf(item)),
    parts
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
  const text = joinedText(ordered);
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
  return registerJoinedMembers(joined, ordered);
}
