import { paragraphFragmentsOf } from './semantic-records.ts';
import type { PageRecord } from './semantic-records.ts';
import { reviewAnchorIndex, type ReviewParagraphAnchor } from './review-support.ts';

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

/** Body projection only: arbitrary reviewAnchorIndex projections keep their own caches. */
export function bodyReviewAnchors(page: PageRecord): ReadonlyMap<string, ReviewParagraphAnchor> {
  const entry = entryFor(page);
  if (entry.anchors) return entry.anchors;
  const result = new Map<string, ReviewParagraphAnchor>();
  for (const [id, anchor] of reviewAnchorIndex({ pages: [page] }, paragraphFragmentsOf)) {
    result.set(id, {
      pageIndex: anchor.pageIndex,
      contentY: anchor.contentY,
      fragmentY: anchor.fragmentY,
      ...(anchor.lines
        ? {
            lines: anchor.lines.map((line) => ({
              range: { end: line.range.end },
              box: { y: line.box.y },
              // When every span belongs to this paragraph, anchorLineY uses range.end.
              // Mixed paragraphs retain their individual extents, including empty arrays.
              ...(line.spans?.some((span) => span.range.paragraphId !== id)
                ? {
                    spans: line.spans.map((span) => ({
                      range: { paragraphId: span.range.paragraphId, end: span.range.end },
                    })),
                  }
                : {}),
            })),
          }
        : {}),
    });
  }
  entry.anchors = result;
  return result;
}
