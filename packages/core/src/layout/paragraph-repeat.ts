import { paragraphCues } from './story-markup.ts';
import { contentsLink } from './paragraph-repeat-link.ts';
import {
  projectTrackedLines,
  sameTrackedParagraph,
  trackedParagraphLabel,
} from './paragraph-repeat-tracked.ts';
import { sameOrderedChildren } from '../store/package/same-ordered-children.ts';
import type { OoxmlElement, OoxmlNode } from '../store/package/ooxml-tree.ts';
import type { ParagraphKeyMemoEntry, ParagraphLayoutCache } from './layout-cache.ts';
import { copyLineHangingPunctuation } from './line-hanging-punctuation.ts';
import { carryNumericWidthProof } from './numeric-width-proof-cache.ts';
import type { ParagraphBreakRequest } from './paragraph-break-request.ts';
import { readOnlyBreakCache } from './paragraph-cache-peek.ts';
import type { PendingLine } from './pending-line.ts';
import { shareSpanList } from './shared-span-lists.ts';
import { paragraphMergeGroupOf } from './story-roots.ts';
import { styleSeparatorMembersOf } from './style-separator-group.ts';
import { isPageBreakNode, PAGE_BREAK_CHAR } from '../store/package/hard-break.ts';
import { ordinaryBreakParagraph, ordinaryTableParagraph } from './table-ordinary-paragraph.ts';

type Variant = (node: OoxmlNode, key: string) => ParagraphKeyMemoEntry | undefined;
type Candidate = { paragraph: WeakRef<OoxmlElement>; key: string };
const indexes = new WeakMap<object, { variant: Variant; candidates: Map<string, Candidate> }>();
const MAX_CANDIDATES = 2048;
// Text bounds that only limit the hash scan before an exact comparison.
// No string is built or kept, so a longer bound adds no retained memory.
// Table AutoFit reuse keeps its own short bound.
const MAX_PLAIN_TEXT = 512;
// A body clause often has 1,000 to 2,000 characters. A miss hashes at most
// this many UTF-16 units, much less work than one line break of the same text.
const MAX_BREAK_TEXT = 4096;
const FNV_OFFSET = 0x811c9dc5;
// Outside UTF-16, so a boundary never hashes like a character.
const RUN_BOUNDARY = 0x10000;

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

/** A copy of `line` that shares its span list, recorded so that placement can copy alignment. */
function shareLine(line: PendingLine): PendingLine {
  shareSpanList(line);
  return { ...line };
}

function isBookmark(node: OoxmlNode): boolean {
  return (
    (node.kind === 'bookmarkStart' || node.kind === 'bookmarkEnd') && node.children.length === 0
  );
}

// Empty w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) or up to 16 plain runs
// (w:r, CT_R, §17.3.2.25) with one w:t each (CT_Text, §17.3.3.31).
// The text hash finds a candidate only. sameOrderedChildren also compares
// every run boundary and property before we copy a break.
// For one run the hash equals fnv1a32 of its text. Each later run also mixes
// in a boundary, so the same text with other run boundaries gets its own
// candidate and cannot replace a reusable one.
type PlainLabel = { hash: number; pageBreak: boolean };
function plainLabel(
  paragraph: OoxmlElement,
  maxText: number,
  allowPageBreak = false
): PlainLabel | undefined {
  const children = paragraph.children;
  const start = children[0]?.kind === 'paragraphProperties' ? 1 : 0;
  if (children.length - start > 16) return;
  let hash = FNV_OFFSET;
  let length = 0;
  let pageBreak = false;
  for (let i = start; i < children.length; i++) {
    const run = children[i]!;
    if (run.kind !== 'run') return;
    const index = run.children[0]?.kind === 'runProperties' ? 1 : 0;
    const text = run.children[index];
    if (run.children.length !== index + 1 || !text) return;
    if (i > start) hash = Math.imul(hash ^ RUN_BOUNDARY, 0x01000193);
    if (allowPageBreak && isPageBreakNode(text)) {
      if (length >= maxText) return;
      length += 1;
      pageBreak = true;
      hash = Math.imul(hash ^ PAGE_BREAK_CHAR.charCodeAt(0), 0x01000193);
      continue;
    }
    if (text.kind !== 'text' || text.children.length !== 1) return;
    const value = text.children[0]!.value;
    // Check the bound before the scan, so a long w:t costs nothing.
    if (value.length + length > maxText) return;
    length += value.length;
    for (let c = 0; c < value.length; c++) hash = Math.imul(hash ^ value.charCodeAt(c), 0x01000193);
  }
  return { hash: hash >>> 0, pageBreak };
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
  const label = plainLabel(content, MAX_PLAIN_TEXT);
  if (label === undefined || !ordinaryTableParagraph(content)) return;
  let candidates = plainParagraphs.get(owner);
  if (!candidates) plainParagraphs.set(owner, (candidates = new Map()));
  const hash = label.hash;
  const other = candidates.get(hash)?.deref();
  if (other && sameOrderedChildren(breakContent(other), content)) return other;
  if (candidates.size >= MAX_CANDIDATES) candidates.clear();
  candidates.set(hash, new WeakRef(paragraph));
  return;
}

/**
 * Index only the surface's frozen snapshots. A weak reference and a cache key
 * never keep a removed paragraph or an evicted line alive. Reuse only the
 * break. Its spans can keep the ranges of the source paragraph. The caller
 * still places every paragraph, and placement names the placed paragraph.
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
    paragraphCues(paragraph) ||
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
  const plain = toc ? undefined : plainLabel(content, MAX_BREAK_TEXT, true);
  // w:ins and w:del (CT_RunTrackChange, §17.13.5.18 and §17.13.5.14)
  // with records of their own. See paragraph-repeat-tracked.ts.
  const tracked =
    toc || plain
      ? undefined
      : trackedParagraphLabel(content, flow.revisionAuthorFilter, MAX_BREAK_TEXT);
  if (!toc && tracked === undefined && (plain === undefined || !ordinaryBreakParagraph(content)))
    return;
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
  const pageBreak = plain?.pageBreak
    ? `${flow.pageBreakMarkOnNextPage}:${flow.pageBreaksIgnored}:${flow.cellAnchorScope?.inTableCell}`
    : '';
  // Keep the contents entry's placement inputs exact. For plain text
  // a hash collision only costs a failed sameOrderedChildren comparison.
  const label = toc?.tag ?? plain?.hash ?? `t${tracked}`;
  const tag = `${v.producerIdentity}:${v.drawingIdentity}:${projection}:${v.exclusionIdentity}:${v.propertiesToken}:${request.available}:${request.indentLeft}:${flow.firstLineOffset ?? 0}:${marker}:${pageBreak}:${label}`;
  const previous = index.candidates.get(tag);
  const other = previous?.paragraph.deref();
  const prior = other && breakContent(other);
  const oldLink = toc && prior?.children[1];
  if (tracked !== undefined) {
    const source =
      previous && prior && sameTrackedParagraph(prior, content)
        ? readOnlyBreakCache(cache)?.get(previous.key)
        : undefined;
    const result = source && projectTrackedLines(source, prior!, content);
    if (result) {
      carryNumericWidthProof(source, result);
      return result;
    }
  } else if (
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
      // A plain copy shares the frozen spans of the source break. Their ranges still name
      // the source paragraph. Every placement gives each span its own copy with the range of
      // the placed paragraph (body-line-placement.ts, cell-line-alignment.ts and
      // ordinary-cell-line.ts), so the published records are the same as for a fresh break.
      // A contents link changes each span's link, so its copy keeps its own spans.
      const result = source.map((line) =>
        copyLineHangingPunctuation(
          line,
          Object.freeze(
            link
              ? {
                  ...line,
                  spans: line.spans.map((span) =>
                    Object.freeze({
                      ...span,
                      ...(span.link ? { link } : {}),
                      range: { ...span.range, paragraphId },
                    })
                  ),
                }
              : shareLine(line)
          )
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
