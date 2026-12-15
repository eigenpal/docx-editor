import { contentsLink } from './paragraph-repeat-link.ts';
import { fnv1a32 } from '../store/package/para-id.ts';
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
import { isPageBreakNode, PAGE_BREAK_CHAR } from '../store/package/hard-break.ts';
import { ordinaryBreakParagraph, ordinaryTableParagraph } from './table-ordinary-paragraph.ts';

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

// w:bookmarkStart (CT_Bookmark, ECMA-376 Part 1 §17.13.6.2) and
// w:bookmarkEnd (CT_MarkupRange, §17.13.6.1) mark positions without
// consuming text. Omit empty markers only from the line-break comparison.
// Field lookup and placement still use the original paragraph.
function breakContent(paragraph: OoxmlElement): OoxmlElement {
  if (
    paragraph.kind !== 'paragraph' ||
    paragraph.children.length > 17 ||
    !paragraph.children.some(isBookmark)
  )
    return paragraph;
  return { ...paragraph, children: paragraph.children.filter((child) => !isBookmark(child)) };
}

function isBookmark(node: OoxmlNode): boolean {
  return (
    (node.kind === 'bookmarkStart' || node.kind === 'bookmarkEnd') && node.children.length === 0
  );
}

// Empty w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) or short plain runs
// (w:r, CT_R, §17.3.2.25) with one w:t each (CT_Text, §17.3.3.31).
// The text finds a candidate only. sameOrderedChildren also compares
// every run boundary and property before we copy a break.
function simpleText(paragraph: OoxmlElement, allowPageBreak = false): string | undefined {
  const children = paragraph.children;
  const start = children[0]?.kind === 'paragraphProperties' ? 1 : 0;
  if (children.length - start > 16) return;
  let label = '';
  for (let i = start; i < children.length; i++) {
    const run = children[i]!;
    if (run.kind !== 'run') return;
    const index = run.children[0]?.kind === 'runProperties' ? 1 : 0;
    const text = run.children[index];
    if (run.children.length !== index + 1 || !text) return;
    if (allowPageBreak && isPageBreakNode(text)) {
      if (label.length >= MAX_TEXT) return;
      label += PAGE_BREAK_CHAR;
      continue;
    }
    if (text.kind !== 'text' || text.children.length !== 1) return;
    const value = text.children[0]!.value;
    if (value.length + label.length > MAX_TEXT) return;
    label += value;
  }
  return label;
}

// A short w:t (CT_Text, §17.3.3.31) after a split can be a slice
// of a very long string. Never keep that string as the lookup key.
// The hash only selects a candidate. Compare the actual children below.
const plainParagraphs = new WeakMap<object, Map<number, WeakRef<OoxmlElement>>>();

/** Find another plain w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) within
 * one measurement context. Callers must also compare their view inputs. */
export function matchingPlainParagraph(
  owner: object,
  paragraph: OoxmlElement
): OoxmlElement | undefined {
  if (
    paragraph.kind !== 'paragraph' ||
    styleSeparatorMembersOf(paragraph) ||
    paragraphMergeGroupOf(paragraph)
  )
    return;
  const content = breakContent(paragraph);
  const text = simpleText(content);
  if (text === undefined || !ordinaryTableParagraph(content)) return;
  let candidates = plainParagraphs.get(owner);
  if (!candidates) plainParagraphs.set(owner, (candidates = new Map()));
  const hash = fnv1a32(text);
  const other = candidates.get(hash)?.deref();
  if (other && sameOrderedChildren(breakContent(other), content)) return other;
  if (candidates.size >= MAX_CANDIDATES) candidates.clear();
  candidates.set(hash, new WeakRef(paragraph));
  return;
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
    flow.fieldCodeRanges?.length ||
    flow.suppressEmptyPlaceholderLine ||
    flow.advanceShifts ||
    styleSeparatorMembersOf(paragraph) ||
    paragraphMergeGroupOf(paragraph)
  )
    return;
  const content = breakContent(paragraph);
  const toc =
    content.children[1]?.kind === 'hyperlink' ? contentsLink(content, request) : undefined;
  if (!toc && flow.tocLinkStyleRanges?.length) return;
  const text = toc ? toc.tag : simpleText(content, true);
  if (text === undefined || (!toc && !ordinaryBreakParagraph(content))) return;
  const v = index.variant(paragraph, key);
  if (!v) return;
  // Include exact dimensions in addition to the cache's rounded width. Only an
  // unmodified key can match a variant, so no placement-specific suffix is lost.
  // For a single contents link the only body projection besides the
  // link itself is the line unit, included above. Every other projection
  // (including the cell end mark) must match in full.
  const projection = toc && flow.projectLink ? 'contents' : v.projectionIdentity;
  // w:numPr (CT_NumPr, ECMA-376 Part 1 §17.3.1.19) can change
  // the first line. Compare all marker metrics as well as the list token.
  // Placement resolves the actual marker separately for each item.
  const marker =
    flow.firstLineMarkerAscent !== undefined || flow.firstLineMinimumBaseline !== undefined
      ? `${flow.firstLineMinimumBaseline}:${flow.firstLineMarkerAscent}:${flow.firstLineMarkerDescent}:${flow.firstLineMarkerEffectRoom}:${flow.firstLineMarkerCenter}`
      : '';
  // A page w:br (CT_Br, §17.3.3.1) can behave differently in a cell,
  // or keep the paragraph mark on the following page.
  const pageBreak = text.includes(PAGE_BREAK_CHAR)
    ? `${flow.pageBreakMarkOnNextPage}:${flow.pageBreaksIgnored}:${flow.cellAnchorScope?.inTableCell}`
    : '';
  // Keep the contents entry's placement inputs exact. For plain text
  // a hash collision only costs a failed sameOrderedChildren comparison.
  const label = toc?.tag ?? fnv1a32(text);
  const tag = `${v.producerIdentity}:${v.drawingIdentity}:${projection}:${v.exclusionIdentity}:${v.propertiesToken}:${request.available}:${request.indentLeft}:${flow.firstLineOffset ?? 0}:${marker}:${pageBreak}:${label}`;
  const previous = index.candidates.get(tag);
  const other = previous?.paragraph.deref();
  const prior = other && breakContent(other);
  const oldLink = toc && prior?.children[1];
  if (
    previous &&
    prior &&
    sameOrderedChildren(
      prior,
      content,
      oldLink?.kind === 'hyperlink' ? oldLink : undefined,
      toc?.link
    )
  ) {
    const source = readOnlyBreakCache(cache)?.get(previous.key);
    if (source) {
      const link = toc && flow.projectLink?.(toc.link);
      if (
        toc &&
        flow.projectLink &&
        (!link ||
          link.kind !== 'internal' ||
          !source.some((line) => line.spans.some((span) => span.link)) ||
          source.some((line) =>
            line.spans.some((span) => span.link && span.link.id !== oldLink?.id)
          ))
      )
        return;
      const result = source.map((line) =>
        copyLineHangingPunctuation(
          line,
          Object.freeze({
            ...line,
            spans: line.spans.map((span) =>
              Object.freeze({
                ...span,
                ...(link && span.link ? { link } : {}),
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
