// Field results for the plain-text clipboard flavour.
//
// A computed field paints its whole result over one model unit, and the paragraph text keeps
// that unit one character wide so offsets stay aligned with the model. A copy needs the
// painted result instead: the text marks each such unit with U+FFFC, and the selection's
// atom speller replaces the mark with the result after the text is sliced by model offsets.

import { paragraphMarkDeleted } from './revision-visibility.ts';
import { findNode, parentNodeOf } from '../store/package/ooxml-edit.ts';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import { fragmentParagraphs, lineSegmentFor } from './line-segments.ts';
import { paragraphDeletedRanges, paragraphLinesFor } from './paragraph-lines.ts';
import { drainLayoutSteps } from './layout-steps.ts';
import { paragraphFragmentsOfBlocks } from './semantic-records.ts';
import type { LineRecord, SemanticLayout } from './semantic-records.ts';

type ParagraphText = (layout: SemanticLayout, paragraphId: string) => string;

const ATOM = '\uFFFC';

/**
 * A model unit the copy leaves out. It keeps the text one unit per offset, so slicing by model
 * offsets still lines up, and the caller strips it from the finished text.
 */
export const REMOVED_COPY_UNIT = '\u0000';

/**
 * `base` with each model unit the copy leaves out replaced by {@link REMOVED_COPY_UNIT}:
 * units the view does not draw (a hidden insertion in the Original view, a hidden deletion
 * in the final views, hidden text) and, when `keepDeleted` is false, deleted units the markup
 * shows struck. Plain text is what the reader is proposing, not the markup around it.
 */
export function copiedText(base: ParagraphText, keepDeleted: boolean): ParagraphText {
  return (layout, paragraphId) => {
    const text = base(layout, paragraphId);
    const drawn = new Uint8Array(text.length);
    for (const { line } of paragraphLinesFor(layout, paragraphId) ?? []) {
      const segment = lineSegmentFor(line, paragraphId);
      if (!segment) continue;
      for (const span of segment.spans) {
        drawn.fill(
          1,
          Math.min(span.range.start, text.length),
          Math.min(span.range.end, text.length)
        );
      }
      for (const drawing of segment.drawings) {
        if (drawing.start < text.length) drawn[drawing.start] = 1;
      }
    }
    if (!keepDeleted) {
      for (const range of paragraphDeletedRanges(layout, paragraphId)) {
        drawn.fill(0, Math.min(range.start, text.length), Math.min(range.end, text.length));
      }
    }
    return maskUndrawn(text, drawn);
  };
}

function maskUndrawn(text: string, drawn: Uint8Array): string {
  // Keep UTF-16 offsets through w:del (CT_RunTrackChange, ECMA-376 Part 1
  // §17.13.5.14). Copy the visible stretches of w:t (CT_Text, §17.3.3.31)
  // together, even when a deletion splits a long paragraph.
  let start = 0;
  let out = '';
  for (let gap = drawn.indexOf(0); gap !== -1; gap = drawn.indexOf(0, start)) {
    const next = drawn.indexOf(1, gap);
    const end = next === -1 ? text.length : next;
    out += text.slice(start, gap) + ''.padEnd(end - gap, REMOVED_COPY_UNIT);
    start = end;
  }
  return start === 0 ? text : out + text.slice(start);
}

/**
 * The painted result of each one-unit field in a paragraph, keyed by its model offset.
 *
 * A result that wraps paints as several spans over the same unit, one on each line, so the
 * spans of one unit join in line order. A result of one character needs no entry: the
 * paragraph text already spells it. A w:ruby group (CT_Ruby, §17.3.3.25)
 * always reads as U+FFFC, even for one ideograph. Spell every base.
 */
export function fieldResultTexts(
  layout: SemanticLayout,
  paragraphId: string
): ReadonlyMap<number, string> {
  const results = new Map<number, string>();
  let singleBases: Set<number> | undefined;
  const lines = new Set<object>();
  const placed = paragraphLinesFor(layout, paragraphId);
  const first = placed[0];
  // Page fields give each occurrence of shared furniture (w:hdr and w:ftr, CT_HdrFtr, ECMA-376
  // Part 1 §17.10.4, §17.10.3) its own line objects. Read the first occurrence, as the base
  // paragraph text does, rather than joining every page. Lines on one page have one occurrence,
  // so most paragraphs need no page.
  const page = placed.some(({ pageIndex }) => pageIndex !== first!.pageIndex)
    ? pageAt(layout, first!.pageIndex)
    : undefined;
  const furniture =
    first &&
    [page?.header, page?.footer].some((story) =>
      story
        ? paragraphFragmentsOfBlocks(story.fragments).some((fragment) =>
            fragment.lines.includes(first.line)
          )
        : false
    );
  for (const { line, pageIndex } of placed) {
    if (furniture && pageIndex !== first.pageIndex) continue;
    if (lines.has(line)) continue;
    lines.add(line);
    for (const span of lineSegmentFor(line, paragraphId)?.spans ?? []) {
      if (!span.fieldAtom && !span.projected) continue;
      if (span.range.end - span.range.start !== 1) continue;
      if (span.ruby && span.text.length === 1) (singleBases ??= new Set()).add(span.range.start);
      results.set(span.range.start, (results.get(span.range.start) ?? '') + span.text);
    }
  }
  for (const [offset, text] of results)
    if (text.length <= 1 && !singleBases?.has(offset)) results.delete(offset);
  return results;
}

/** The page with this index. Its place in the list is only a hint, so check the index. */
function pageAt(layout: SemanticLayout, index: number) {
  const page = layout.pages[index];
  return page?.index === index ? page : layout.pages.find((page) => page.index === index);
}

/** The readers one copy of `layout` needs to spell its field results. */
export interface FieldResultSpeller {
  /** The base text, with each spelled field unit marked as U+FFFC, to slice by model offsets. */
  readonly markedText: ParagraphText;
  /** The result at a marked unit, or null when no field sits there. */
  readonly resultAt: (paragraphId: string, offset: number) => string | null;
  /** The base text, with each field result spelled in full, for whole-paragraph reads. */
  readonly spelledText: ParagraphText;
}

export function fieldResultSpeller(
  layout: SemanticLayout,
  base: ParagraphText
): FieldResultSpeller {
  const known = new Map<string, ReadonlyMap<number, string>>();
  const resultsOf = (paragraphId: string) => {
    let results = known.get(paragraphId);
    if (!results) known.set(paragraphId, (results = fieldResultTexts(layout, paragraphId)));
    return results;
  };
  // Substitute long field results and phonetic bases at their one model offset.
  // Leave plain w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31) intact. A range
  // marks the unit for slicing, while a whole cell can spell it immediately.
  const project = (paragraphId: string, spell: boolean): string => {
    const text = base(layout, paragraphId);
    const results = resultsOf(paragraphId);
    if (!results.size) return text;
    const units = text.split('');
    for (const [offset, result] of results)
      if (offset < units.length && units[offset] !== REMOVED_COPY_UNIT)
        units[offset] = spell ? result : ATOM;
    return units.join('');
  };
  return {
    markedText: (_layout, paragraphId) => project(paragraphId, false),
    resultAt: (paragraphId, offset) => resultsOf(paragraphId).get(offset) ?? null,
    spelledText: (_layout, paragraphId) => project(paragraphId, true),
  };
}

// Only the proposed text can use a cached string with deletion markers.
type BodyText = string | { readonly proposed: string } | null;
const textByLayout = new WeakMap<SemanticLayout, ReadonlyMap<string, BodyText>>();

/**
 * Ordinary w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31) in a large body
 * selection. Read the fragments once, without building paragraph, field and
 * deleted-range indexes for every table cell. Use the complete reader for
 * mixed lines, hidden text, repeats, and w:fldChar (CT_FldChar, §17.16.18).
 */
export function bodyCopyText(
  layout: SemanticLayout,
  fallback: ParagraphText,
  proposed = false
): ParagraphText {
  const values = textByLayout.get(layout) ?? drainLayoutSteps(bodyCopyTextSteps(layout));
  return (source, id) => {
    const value = values.get(id);
    if (typeof value === 'string') return value;
    return proposed && value ? value.proposed : fallback(source, id);
  };
}

// A contiguous line needs no paragraph index. If a deletion reaches outside
// the line, the full reader must merge the ranges across lines first.
function ordinaryLineText(line: LineRecord): string | null {
  if (line.drawings?.length) return null;
  const { start, end } = line.range;
  let text = '';
  for (const span of line.spans) {
    if (
      span.fieldAtom ||
      span.projected ||
      span.unsupported ||
      span.range.start !== start + text.length ||
      span.range.end - span.range.start !== span.text.length ||
      span.text.includes('\u00ad')
    )
      return null;
    text += span.text;
  }
  if (start + text.length !== end) return null;
  if (!line.deletedRanges?.length) return text;
  const drawn = new Uint8Array(text.length).fill(1);
  for (const range of line.deletedRanges) {
    if (range.start < start || range.end > end || range.end < range.start) return null;
    drawn.fill(0, range.start - start, range.end - start);
  }
  return maskUndrawn(text, drawn);
}

// Schedule this in small idle slices for a large selection. Keep the
// fallback reader local to each copy, including its revision view.
export function* bodyCopyTextSteps(layout: SemanticLayout) {
  const prior = textByLayout.get(layout);
  if (prior) return prior;
  const values = new Map<string, BodyText>();
  let count = 0;
  for (const page of layout.pages) {
    for (const fragment of paragraphFragmentsOfBlocks(page.fragments)) {
      if (++count % 1024 === 0) yield;
      const ids = fragmentParagraphs(fragment);
      const id = fragment.paragraphId;
      if (ids.length !== 1 || ids[0] !== id) {
        for (const member of ids) values.set(member, null);
        continue;
      }
      const previous = values.get(id);
      if (previous === null) continue;
      let proposedOnly = typeof previous === 'object';
      let text: string | null = typeof previous === 'object' ? previous.proposed : (previous ?? '');
      for (const line of fragment.lines) {
        if (line.range.paragraphId !== id || line.range.start !== text.length) {
          text = null;
          break;
        }
        const next = ordinaryLineText(line);
        if (next === null) {
          text = null;
          break;
        }
        if (line.deletedRanges?.length) proposedOnly = true;
        text += next;
      }
      values.set(id, proposedOnly && text !== null ? { proposed: text } : text);
    }
  }
  textByLayout.set(layout, values);
  return values;
}

/** Whether the paragraph's own mark is a pending deletion: plain text joins it to the next. */
export function markDeletedIn(part: OoxmlPart, paragraphId: string): boolean {
  const paragraph = findNode(part, paragraphId);
  if (!paragraph || !paragraphMarkDeleted(paragraph)) return false;
  // Only a paragraph that follows in the same container takes the joined text. A deleted
  // mark before a table or at the end of a cell joins nothing, so the break stays.
  const siblings = parentNodeOf(part, paragraphId)?.children ?? [];
  const next = siblings[siblings.findIndex((child) => child.id === paragraphId) + 1];
  return next?.kind === 'paragraph';
}
