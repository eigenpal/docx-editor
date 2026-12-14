/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Where the review pane's cards sit, shared so the React and Vue rails cannot drift.

/** A draft has a slot but no review item until submission. */
export const COMPOSE_KEY = '\u0000compose';
/** Reserve this many CSS pixels before the first measurement of a draft or floating card. */
export const DEFAULT_CARD_HEIGHT = 72;
/** A folded card shows only the header and its padding. */
const COLLAPSED_CARD_HEIGHT = 64;
/** Fold a card when it moves about half a viewport away from its text. */
const COLLAPSE_DISPLACEMENT_PX = 480;

/** One card slot in document order. `anchorY` is in layout points, null before placement. */
export interface RailStackEntry {
  readonly key: string;
  readonly anchorY: number | null;
  /** The open card stays at its own text; the cards around it make room. */
  readonly isActive?: boolean;
  /** Only unmeasured, unfolded cards need a text estimate. */
  readonly text?: string;
  readonly replacedText?: string;
}

/**
 * Put the draft beside the start of its range (commentRangeStart, CT_MarkupRange,
 * ECMA-376 Part 1, 17.13.4.4). Otherwise a long run of earlier cards can put the
 * focused input below the viewport. An already open card keeps its place. If it
 * shares the line, put the draft right after it, ahead of the other closed cards.
 */
export function withDraftSlot(
  roots: readonly RailStackEntry[],
  key: string,
  anchorY: number | null
): readonly RailStackEntry[] {
  if (anchorY === null) return roots;
  const active = roots.findIndex((entry) => entry.isActive && entry.anchorY !== null);
  const at =
    roots[active]?.anchorY === anchorY
      ? active + 1
      : roots.findIndex((entry) => entry.anchorY !== null && entry.anchorY > anchorY);
  const draft = { key, anchorY, isActive: active < 0 };
  return at < 0 ? [...roots, draft] : [...roots.slice(0, at), draft, ...roots.slice(at)];
}

export interface RailStackOptions {
  /** CSS pixels between cards. */
  readonly gap: number;
  /** Layout points to CSS pixels. */
  readonly scale: number;
  /** A card pushed further than this from its text, in CSS pixels, collapses. */
  readonly collapseAfterPx: number;
  /** A card's height in CSS pixels, full or collapsed. */
  readonly heightOf: (entry: RailStackEntry, collapsed: boolean) => number;
  /** A host card can stay taller than the standard header even when folded. */
  readonly measuredHeights?: ReadonlyMap<string, number>;
  /** Whether this card may collapse at all. The open card never does. */
  readonly collapsible: (entry: RailStackEntry) => boolean;
}

export interface RailStack {
  /** Each card's top, in layout points. */
  readonly positions: ReadonlyMap<string, number>;
  /** The cards pushed far enough from their text to collapse. */
  readonly collapsed: ReadonlySet<string>;
  /** Extra scroll space needed above the first page, in CSS pixels. */
  readonly overflow: number;
  /** Bottom of the last slot, in CSS pixels from the first page. */
  readonly bottom: number;
}

const NO_COLUMN: RailStack = {
  positions: new Map(),
  collapsed: new Set(),
  overflow: 0,
  bottom: 0,
};

/**
 * Only the expanded column stacks a card for every comment (CT_Comment,
 * ECMA-376 Part 1, 17.13.4.2) or insertion (ins, CT_RunTrackChange, 17.13.5.18).
 * A marker strip has at most one floating card, placed by compactCardTop.
 */
export function stackReviewColumn(
  roots: readonly RailStackEntry[],
  options: {
    readonly expanded: boolean;
    readonly draftAnchorY: number | null;
    readonly heights: ReadonlyMap<string, number>;
    readonly gap: number;
    readonly scale: number;
  }
): RailStack {
  if (!options.expanded) return NO_COLUMN;
  const { draftAnchorY, heights, gap, scale } = options;
  return stackRailCards(withDraftSlot(roots, COMPOSE_KEY, draftAnchorY), {
    gap,
    scale,
    collapseAfterPx: COLLAPSE_DISPLACEMENT_PX,
    measuredHeights: heights,
    heightOf(entry, folded) {
      if (folded) return COLLAPSED_CARD_HEIGHT;
      const measured = heights.get(entry.key);
      if (measured !== undefined) return measured;
      const text = entry.text;
      if (text === undefined) return DEFAULT_CARD_HEIGHT;
      // Estimate only the slots that need it. The summary wraps at about
      // 36 characters per line. Its header and padding occupy 64 CSS pixels.
      const length = text.length + (entry.replacedText?.length ?? 0);
      return COLLAPSED_CARD_HEIGHT + 20 * Math.min(6, Math.max(1, Math.ceil(length / 36)));
    },
    collapsible: (entry) => entry.key !== COMPOSE_KEY,
  });
}

/**
 * Stack cards so none overlap, keeping the open card beside its text.
 *
 * Without an open card, the run goes top-down: each card sits at its text or just below the
 * card before it. With one, that card sits exactly at its text. The cards before it move up
 * as far as they must, and the cards after it move down. A dense page otherwise pushed the
 * open card below the pane while its text was in view, so Next Change highlighted text whose
 * card nobody could see. When several cards are open, as the two halves of a replacement are,
 * the first one anchors and the rest follow it.
 */
export function stackRailCards(
  entries: readonly RailStackEntry[],
  options: RailStackOptions
): RailStack {
  const positions = new Map<string, number>();
  const collapsed = new Set<string>();
  const { gap, scale } = options;
  const span = (height: number) => (height + gap) / scale;
  // Custom cards need not use the packaged summary, which hides on collapse.
  // Reserve at least the measured height for a folded slot in either direction.
  const slotHeight = (entry: RailStackEntry, folded: boolean) =>
    folded
      ? Math.max(options.heightOf(entry, true), options.measuredHeights?.get(entry.key) ?? 0)
      : options.heightOf(entry, false);
  const folds = (entry: RailStackEntry, top: number) =>
    entry.anchorY !== null &&
    Math.abs(top - entry.anchorY) * scale > options.collapseAfterPx &&
    !entry.isActive &&
    options.collapsible(entry);

  const pinned = entries.findIndex((entry) => entry.isActive && entry.anchorY !== null);
  // Downward from the pinned card, or from the top when nothing is open.
  let cursor = Number.NEGATIVE_INFINITY;
  for (let index = Math.max(pinned, 0); index < entries.length; index += 1) {
    const entry = entries[index]!;
    // A card with no geometry yet keeps its place after the card before it. Without a
    // `top` it would fall back into normal flow under the absolutely positioned cards.
    const top =
      entry.anchorY === null
        ? Number.isFinite(cursor)
          ? cursor
          : 0
        : Math.max(entry.anchorY, cursor);
    positions.set(entry.key, top);
    const folded = folds(entry, top);
    if (folded) collapsed.add(entry.key);
    cursor = top + span(slotHeight(entry, folded));
  }
  // Upward from the pinned card: each earlier card ends above the card after it.
  for (let index = pinned - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    const below = positions.get(entries[index + 1]!.key)!;
    const place = (height: number) => {
      const limit = below - span(height);
      return entry.anchorY === null ? limit : Math.min(entry.anchorY, limit);
    };
    // Decide from the FOLDED height, which never changes. The rail measures a card as it is
    // drawn, so a folded card reports its folded height as its full one on the next pass. A
    // decision from that height unfolded the card, which then measured full and folded
    // again, until React gave up on the loop.
    const folded = folds(entry, place(options.heightOf(entry, true)));
    if (folded) collapsed.add(entry.key);
    positions.set(entry.key, place(slotHeight(entry, folded)));
  }
  const first = entries[0];
  const overflow = first ? Math.max(0, -(positions.get(first.key) ?? 0) * scale) : 0;
  // Reserve the entire run even when the last slots are not mounted. Otherwise
  // scrolling to the end of one tall comment only reveals the next scroll step.
  const bottom = entries.length ? cursor * scale - gap : 0;
  return { positions, collapsed, overflow, bottom };
}

/**
 * The public `useStackedReviewPositions` hooks: the same stacking without folding. An entry
 * that carries `isActive: true`, as every review placement does while its card is open, stays
 * at its anchor, so a host rail gets the same behavior as the packaged one.
 */
export function stackReviewPositions(
  entries: readonly { readonly key: string; readonly anchorY: number | null }[],
  heights: ReadonlyMap<string, number>,
  options: { readonly gap: number; readonly scale: number; readonly defaultHeight: number }
): ReadonlyMap<string, number> {
  return stackRailCards(
    entries.map((entry) => ({
      key: entry.key,
      anchorY: entry.anchorY,
      isActive: 'isActive' in entry && entry.isActive === true,
    })),
    {
      gap: options.gap,
      scale: options.scale,
      collapseAfterPx: Number.POSITIVE_INFINITY,
      heightOf: ({ key }) => heights.get(key) ?? options.defaultHeight,
      collapsible: () => false,
    }
  ).positions;
}

/** In a narrow viewport the draft stays at the selection. Move an overlapping open card
 * below it. Keep the card mounted so it keeps any unfinished reply. All values are pixels. */
export function compactCardTop(
  card: number | null,
  draft: number | null,
  cardHeight: number,
  draftHeight: number,
  gap: number
): number | null {
  if (card === null || draft === null || card + cardHeight + gap <= draft) return card;
  return Math.max(card, draft + draftHeight + gap);
}
