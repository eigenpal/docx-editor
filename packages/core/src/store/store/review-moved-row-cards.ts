// Review cards of a tracked table row move.
//
// A row move in the form other DOCX applications write records each paragraph mark of the moved
// rows as moved (`w:pPr/w:rPr/w:moveFrom` and `w:moveTo`, `CT_TrackChange`, 17.13.5.21 and
// 17.13.5.26) and wraps the run content (`CT_RunTrackChange`, 17.13.5.22 and 17.13.5.25) in one
// named move container (`CT_MoveBookmark`, 17.13.5.24 and 17.13.5.28). Without this step the
// queue listed one card per mark and per cell text. The move is listed as two cards instead, one
// per half: "moved from" over the source rows and "moved to" over the destination rows. A
// decision on either card decides the whole move (`movedRowGroups`).

import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import {
  registerRevisionSiteNodeIds,
  revisionSiteNodeIdsOf,
  type ReviewRange,
  type ReviewRevisionItem,
} from './review-items.ts';
import { textUnder } from './review-text.ts';
import { movedRowHalves } from './revision-table-moved-rows.ts';
import type { RevisionSite } from './tree-op-revisions.ts';

/** The paragraphs of the rows, nested tables included, in document order. */
function rowParagraphs(node: OoxmlNode, out: OoxmlElement[]): void {
  if (node.kind === 'textValue') return;
  if (node.kind === 'paragraph') {
    out.push(node);
    return;
  }
  for (const child of node.children) rowParagraphs(child, out);
}

/** One range per paragraph, from the first to the last offset the cards cover in it. */
function paragraphRanges(ranges: readonly ReviewRange[]): ReviewRange[] {
  const byParagraph = new Map<string, ReviewRange>();
  for (const range of ranges) {
    const known = byParagraph.get(range.start.paragraphId);
    if (!known || range.end.paragraphId !== range.start.paragraphId) {
      if (!known) byParagraph.set(range.start.paragraphId, range);
      continue;
    }
    byParagraph.set(range.start.paragraphId, {
      partName: known.partName,
      start: { ...known.start, offset: Math.min(known.start.offset, range.start.offset) },
      end: { ...known.end, offset: Math.max(known.end.offset, range.end.offset) },
    });
  }
  return [...byParagraph.values()];
}

/** `items` with the cards of each half of a tracked row move joined into one card. */
export function groupMovedRowCards(
  part: OoxmlPart,
  items: readonly ReviewRevisionItem[],
  sites: readonly RevisionSite[]
): readonly ReviewRevisionItem[] {
  const halves = movedRowHalves(part.root, sites);
  if (halves.length === 0) return items;
  const siteIds = new Set(sites.map((site) => site.node.id));
  const consumed = new Set<ReviewRevisionItem>();
  const replacements = new Map<ReviewRevisionItem, ReviewRevisionItem>();
  const lockedCards: { card: ReviewRevisionItem; paragraph: string }[] = [];
  for (const half of halves) {
    const members = items.filter((item) => {
      const ids = revisionSiteNodeIdsOf(item);
      return ids.length > 0 && ids.every((id) => half.siteIds.has(id));
    });
    if (half.locked) {
      const card = members.length === 1 ? lockedHalfCard(part, members[0]!, half) : null;
      if (card) {
        consumed.add(members[0]!);
        lockedCards.push(card);
      }
      continue;
    }
    if (members.length < 2) continue;
    const primary = members[0]!;
    const paragraphs: OoxmlElement[] = [];
    for (const row of half.rows) rowParagraphs(row, paragraphs);
    // The text of each paragraph, without other tracked changes: those keep their own cards.
    const text = paragraphs.map((paragraph) =>
      paragraph.children
        .filter(
          (child) =>
            child.kind !== 'textValue' &&
            child.localName !== 'pPr' &&
            (half.siteIds.has(child.id) || !siteIds.has(child.id))
        )
        .map(textUnder)
        .join('')
    );
    const { markDirection: _mark, ...rest } = primary;
    const grouped = registerRevisionSiteNodeIds(
      {
        ...rest,
        revisionKind: half.direction,
        addresses: [
          ...new Map(
            members
              .flatMap((item) => item.addresses)
              .map((address) => [
                JSON.stringify([address.id, address.author, address.date ?? null]),
                address,
              ])
          ).values(),
        ],
        text: text.join('\n'),
        ranges: paragraphRanges(members.flatMap((item) => item.ranges)),
        nesting: members.reduce((depth, item) => Math.min(depth, item.nesting), primary.nesting),
        readOnly: members.some((item) => item.readOnly),
      },
      members.flatMap(revisionSiteNodeIdsOf)
    );
    replacements.set(primary, grouped);
    for (const item of members) if (item !== primary) consumed.add(item);
  }
  if (replacements.size === 0 && lockedCards.length === 0) return items;
  const grouped = items
    .filter((item) => !consumed.has(item))
    .map((item) => replacements.get(item) ?? item);
  return lockedCards.length ? inDocumentOrder(part, grouped, lockedCards) : grouped;
}

/**
 * The card of one half of a locked-form row move (`lockedRowMoves`): its range start is its one
 * site, and it reads the text of its rows, deleted text included, over their paragraphs.
 */
function lockedHalfCard(
  part: OoxmlPart,
  member: ReviewRevisionItem,
  half: { readonly direction: 'moveFrom' | 'moveTo'; readonly rows: readonly OoxmlElement[] }
): { card: ReviewRevisionItem; paragraph: string } | null {
  const paragraphs: OoxmlElement[] = [];
  for (const row of half.rows) rowParagraphs(row, paragraphs);
  const first = paragraphs[0];
  const last = paragraphs[paragraphs.length - 1];
  if (!first || !last) return null;
  const { markDirection: _mark, ...rest } = member;
  const card = registerRevisionSiteNodeIds(
    {
      ...rest,
      revisionKind: half.direction,
      text: paragraphs.map(textUnder).join('\n'),
      ranges: [
        {
          partName: part.name,
          start: { paragraphId: first.id, offset: 0 },
          end: { paragraphId: last.id, offset: textUnder(last).length },
        },
      ],
    },
    revisionSiteNodeIdsOf(member)
  );
  return { card, paragraph: first.id };
}

/** `items` with each locked-form half card before the first card at or after its rows. */
function inDocumentOrder(
  part: OoxmlPart,
  items: readonly ReviewRevisionItem[],
  cards: readonly { card: ReviewRevisionItem; paragraph: string }[]
): ReviewRevisionItem[] {
  const order = new Map<string, number>();
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'paragraph') order.set(node.id, order.size);
    node.children.forEach(visit);
  };
  visit(part.root);
  const at = (paragraph: string | undefined) =>
    paragraph === undefined ? undefined : order.get(paragraph);
  const out = [...items];
  for (const { card, paragraph } of [...cards].sort(
    (a, b) => (at(a.paragraph) ?? 0) - (at(b.paragraph) ?? 0)
  )) {
    const position = at(paragraph) ?? Number.MAX_SAFE_INTEGER;
    const index = out.findIndex((item) => {
      if (item.revisionKind === 'moveTo' || item.revisionKind === 'moveFrom')
        if (cards.some((entry) => entry.card === item)) return false;
      const start = at(item.ranges[0]?.start.paragraphId);
      return start !== undefined && start >= position;
    });
    out.splice(index === -1 ? out.length : index, 0, card);
  }
  return out;
}
