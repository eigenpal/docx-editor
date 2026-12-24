// The review card of a suggested section break that changes how the next section starts.
//
// The break is an inserted paragraph mark (ECMA-376 Part 1 §17.13.5.20) and the change is a
// `w:sectPrChange` (§17.13.5.32) under the same address, so the queue lists one card for both.

import type { OoxmlPart } from '../package/ooxml-tree.ts';
import {
  registerRevisionSiteNodeIds,
  revisionSiteNodeIdsOf,
  type ReviewRevisionItem,
} from './review-items.ts';
import { suggestedBreakStarts } from './suggested-section-break.ts';
import type { RevisionSite } from './tree-op-revisions.ts';

/** `items` with each section change joined to the card of the suggested break that made it. */
export function groupSuggestedBreakCards(
  items: readonly ReviewRevisionItem[],
  part: OoxmlPart,
  sites: readonly RevisionSite[]
): readonly ReviewRevisionItem[] {
  if (!sites.some((site) => site.node.localName === 'sectPrChange')) return items;
  const starts = suggestedBreakStarts(part.root);
  if (starts.length === 0) return items;
  const cards = [...items];
  const cardOf = new Map<string, number>();
  items.forEach((item, index) => {
    for (const id of revisionSiteNodeIdsOf(item)) cardOf.set(id, index);
  });
  const joined = new Set<number>();
  for (const { mark, record } of starts) {
    const into = cardOf.get(mark.id);
    const from = cardOf.get(record.id);
    if (into === undefined || from === undefined || into === from || joined.has(from)) continue;
    const card = cards[into]!;
    const change = cards[from]!;
    cards[into] = registerRevisionSiteNodeIds(
      { ...card, readOnly: card.readOnly || change.readOnly },
      [...revisionSiteNodeIdsOf(card), ...revisionSiteNodeIdsOf(change)]
    );
    joined.add(from);
  }
  return cards.filter((_, index) => !joined.has(index));
}
