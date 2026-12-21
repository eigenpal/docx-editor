import { paragraphFragmentsOf } from './semantic-records.ts';
import type { PageRecord } from './semantic-records.ts';
import type { ReviewParagraphAnchor } from './review-support.ts';

// Keep only the compact geometry. Neither entry holds a page or its fragments.
interface BodyAnchors {
  readonly pageIndex: number;
  readonly contentY: number;
  anchors?: ReadonlyMap<string, ReviewParagraphAnchor>;
}
const byPage = new WeakMap<PageRecord, BodyAnchors>();
const byFragments = new WeakMap<PageRecord['fragments'], BodyAnchors>();

function remember(page: PageRecord, entry: BodyAnchors): BodyAnchors {
  byPage.set(page, entry);
  byFragments.set(page.fragments, entry);
  return entry;
}

function entryFor(page: PageRecord): BodyAnchors {
  const known = byPage.get(page);
  if (known) return known;
  // Progressive opening wraps unchanged paragraph fragments (p, CT_P,
  // ECMA-376 Part 1, 17.3.1.22) in new page records. Reuse their lines
  // only at the same page index and origin. Page margins (pgMar, CT_PageMar,
  // 17.6.11) can move the text without changing the fragments. Keep earlier
  // pages' entries stable even if a later layout moves the same fragments.
  const shared = byFragments.get(page.fragments);
  const {
    index: pageIndex,
    contentBox: { y: contentY },
  } = page;
  return remember(
    page,
    shared?.pageIndex === pageIndex && shared.contentY === contentY
      ? shared
      : { pageIndex, contentY }
  );
}

/** Caller proves unchanged body paragraph ranges, order, and vertical geometry. */
export function carryBodyReviewAnchors(before: PageRecord, after: PageRecord): void {
  if (before.index === after.index && before.contentBox.y === after.contentBox.y)
    remember(after, entryFor(before));
}

type CompactLines = NonNullable<ReviewParagraphAnchor['lines']>;
type PageRecordLines = ReturnType<typeof paragraphFragmentsOf>[number]['lines'];

function compactLines(
  lines: PageRecordLines,
  paragraphId: string,
  into: CompactLines[number][] = [],
  ownedOnly = false
): CompactLines[number][] {
  for (const line of lines) {
    const spans = line.spans;
    const range = { end: line.range.end };
    const box = { y: line.box.y };
    // When every span belongs to this paragraph, anchorLineY uses range.end.
    // Mixed paragraphs retain their individual extents, including empty arrays.
    // Build each shape directly: a conditional object spread costs more than the walk.
    into.push(
      !ownedOnly && spans.some((span) => span.range.paragraphId !== paragraphId)
        ? {
            range,
            box,
            spans: spans.map((span) => ({
              range: { paragraphId: span.range.paragraphId, end: span.range.end },
            })),
          }
        : { range, box }
    );
  }
  return into;
}

/**
 * Body projection only: arbitrary reviewAnchorIndex projections keep their own caches.
 *
 * One pass over the page's paragraph fragments (p, CT_P, ECMA-376 Part 1, 17.3.1.22)
 * writes the compact anchors directly. It gives the same anchors as
 * reviewAnchorIndex over paragraphFragmentsOf, without an intermediate full-line map.
 */
export function bodyReviewAnchors(page: PageRecord): ReadonlyMap<string, ReviewParagraphAnchor> {
  const entry = entryFor(page);
  if (entry.anchors) return entry.anchors;
  const result = new Map<string, ReviewParagraphAnchor>();
  const columns = new Map<string, CompactLines[number][]>();
  const {
    index: pageIndex,
    contentBox: { y: contentY },
  } = page;
  for (const fragment of paragraphFragmentsOf(page)) {
    // Every paragraph whose content this fragment holds. A resolved view lays a
    // merged group out as one fragment named after the survivor. Without another
    // paragraph, no line needs its span extents: read the spans only once.
    const own = fragment.paragraphId;
    let held: Set<string> | undefined;
    for (const line of fragment.lines) {
      const spans = line.spans;
      for (let i = 0; i < spans.length; i++) {
        const id = spans[i]!.range.paragraphId;
        if (id !== own) (held ??= new Set([own])).add(id);
      }
    }
    for (const paragraphId of held ?? [own]) {
      const first = result.get(paragraphId);
      if (first) {
        // A column break (br, CT_Br, 17.3.3.1) can split a paragraph twice on one
        // page. Both fragments use the page content box as their origin.
        if (!fragment.lines.length) continue;
        let lines = columns.get(paragraphId);
        if (!lines) {
          lines = [...(first.lines ?? [])];
          columns.set(paragraphId, lines);
          result.set(paragraphId, { ...first, lines });
        }
        compactLines(fragment.lines, paragraphId, lines, !held);
        continue;
      }
      result.set(paragraphId, {
        pageIndex,
        contentY,
        fragmentY: fragment.box.y,
        lines: compactLines(fragment.lines, paragraphId, [], !held),
      });
    }
  }
  entry.anchors = result;
  return result;
}
