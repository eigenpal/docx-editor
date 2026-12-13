import { sameOrderedChildren } from '../store/package/same-ordered-children.ts';
import type { OoxmlElement, OoxmlNode } from '../store/package/ooxml-tree.ts';
import type { ParagraphKeyMemoEntry, ParagraphLayoutCache } from './layout-cache.ts';
import { copyLineHangingPunctuation } from './line-hanging-punctuation.ts';
import { carryNumericWidthProof } from './numeric-width-proof-cache.ts';
import type { ParagraphBreakRequest } from './paragraph-break-request.ts';
import { readOnlyBreakCache } from './paragraph-cache-peek.ts';
import type { PendingLine } from './pending-line.ts';
import { paragraphMergeGroupOf } from './story-roots.ts';
import { styleSeparatorMembersOf } from './style-separator-group.ts';
import { ordinaryTableParagraph } from './table-ordinary-paragraph.ts';

type Variant = (node: OoxmlNode, key: string) => ParagraphKeyMemoEntry | undefined;
type Candidate = { paragraph: WeakRef<OoxmlElement>; key: string };
const indexes = new WeakMap<object, { variant: Variant; candidates: Map<string, Candidate> }>();
const MAX_CANDIDATES = 2048;
const MAX_TEXT = 512;

export function enableRepeatedParagraphs(cache: object, variant: Variant): void {
  indexes.set(cache, { variant, candidates: new Map() });
}

export function clearRepeatedParagraphs(cache: object): void {
  indexes.get(cache)?.candidates.clear();
}

// Empty w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) or short plain runs
// (w:r, CT_R, §17.3.2.25) with one w:t each (CT_Text, §17.3.3.31).
// The text finds a candidate only. sameOrderedChildren also compares
// every run boundary and property before we copy a break.
function simpleText(paragraph: OoxmlElement): string | undefined {
  const children = paragraph.children;
  const start = children[0]?.kind === 'paragraphProperties' ? 1 : 0;
  if (children.length - start > 16) return;
  let label = '';
  for (let i = start; i < children.length; i++) {
    const run = children[i]!;
    if (run.kind !== 'run') return;
    const index = run.children[0]?.kind === 'runProperties' ? 1 : 0;
    const text = run.children[index];
    if (run.children.length !== index + 1 || text?.kind !== 'text' || text.children.length !== 1)
      return;
    const value = text.children[0]!.value;
    if (value.length + label.length > MAX_TEXT) return;
    label += value;
  }
  return label;
}

/**
 * Index only the surface's frozen snapshots. A weak reference and a cache key
 * never keep a removed paragraph or an evicted line alive. Reuse only the
 * break, with fresh source ranges. The caller still places every paragraph.
 */
export function repeatedParagraphLines(
  cache: ParagraphLayoutCache<readonly PendingLine[]>,
  key: string,
  request: Omit<ParagraphBreakRequest, 'cache' | 'cacheKey'>
): readonly PendingLine[] | undefined {
  const index = indexes.get(cache);
  if (!index) return;
  const { paragraph, flow, paragraphId } = request;
  if (
    paragraph.kind !== 'paragraph' ||
    flow.startOffset ||
    flow.pageExclusionZones?.length ||
    flow.firstLineMinimumBaseline !== undefined ||
    flow.firstLineMarkerAscent !== undefined ||
    flow.fieldCodeRanges?.length ||
    flow.tocLinkStyleRanges?.length ||
    flow.suppressEmptyPlaceholderLine ||
    flow.advanceShifts ||
    styleSeparatorMembersOf(paragraph) ||
    paragraphMergeGroupOf(paragraph)
  )
    return;
  const text = simpleText(paragraph);
  if (text === undefined || !ordinaryTableParagraph(paragraph)) return;
  const v = index.variant(paragraph, key);
  if (!v) return;
  // Include exact dimensions in addition to the cache's rounded width. Only an
  // unmodified key can match a variant, so no placement-specific suffix is lost.
  const tag = `${v.producerIdentity}:${v.drawingIdentity}:${v.projectionIdentity}:${v.exclusionIdentity}:${v.propertiesToken}:${request.available}:${request.indentLeft}:${flow.firstLineOffset ?? 0}:${text}`;
  const previous = index.candidates.get(tag);
  const other = previous?.paragraph.deref();
  if (previous && other && sameOrderedChildren(other, paragraph)) {
    const source = readOnlyBreakCache(cache)?.get(previous.key);
    if (source) {
      const result = source.map((line) =>
        copyLineHangingPunctuation(
          line,
          Object.freeze({
            ...line,
            spans: line.spans.map((span) =>
              Object.freeze({
                ...span,
                range: { ...span.range, paragraphId },
              })
            ),
          })
        )
      );
      carryNumericWidthProof(source, result);
      return result;
    }
  }
  if (index.candidates.size >= MAX_CANDIDATES) index.candidates.clear();
  index.candidates.set(tag, { paragraph: new WeakRef(paragraph), key });
  return;
}
