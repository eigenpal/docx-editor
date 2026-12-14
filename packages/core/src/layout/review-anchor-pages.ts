import type { ReviewParagraphAnchor } from './review-support.ts';

// A paragraph (p, CT_P, ECMA-376 Part 1, 17.3.1.22) may hold a commentRangeStart
// (CT_MarkupRange, 17.13.4.4) or ins (CT_RunTrackChange, 17.13.5.18) after a
// page boundary. Keep each page's own origin. Never modify a cached page anchor:
// another layout can reuse the page with a different continuation.
type Anchor = ReviewParagraphAnchor;
const parts = new WeakMap<Anchor, readonly Anchor[]>();

export function reviewAnchorParts(anchor: Anchor): readonly Anchor[] | undefined {
  return parts.get(anchor);
}

export function joinedReviewAnchor(fragments: readonly Anchor[]): Anchor {
  const first = { ...fragments[0]! };
  parts.set(first, fragments);
  return first;
}

/** Collect continuations in one pass. Ordinary paragraphs keep their page anchor by identity. */
export function collectReviewAnchors<T>(
  pages: readonly T[],
  anchorsOf: (page: T) => ReadonlyMap<string, Anchor>
): Map<string, Anchor> {
  const anchors = new Map<string, Anchor>();
  const split = new Map<string, Anchor[]>();
  for (const page of pages) {
    for (const [id, anchor] of anchorsOf(page)) {
      const first = anchors.get(id);
      if (!first) anchors.set(id, anchor);
      else {
        const previous = split.get(id);
        if (previous) previous.push(anchor);
        else split.set(id, [first, anchor]);
      }
    }
  }
  for (const [id, fragments] of split) anchors.set(id, joinedReviewAnchor(fragments));
  return anchors;
}
