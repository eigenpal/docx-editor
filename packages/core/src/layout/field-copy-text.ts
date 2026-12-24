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
import type { SemanticLayout } from './semantic-records.ts';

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
    if (!drawn.includes(0)) return text;
    let out = '';
    for (let offset = 0; offset < text.length; offset += 1) {
      out += drawn[offset] ? text[offset] : REMOVED_COPY_UNIT;
    }
    return out;
  };
}

/**
 * The painted result of each one-unit field in a paragraph, keyed by its model offset.
 *
 * A result that wraps paints as several spans over the same unit, one on each line, so the
 * spans of one unit join in line order. A result of one character needs no entry: the
 * paragraph text already spells it.
 */
export function fieldResultTexts(
  layout: SemanticLayout,
  paragraphId: string
): ReadonlyMap<number, string> {
  const results = new Map<number, string>();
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
      results.set(span.range.start, (results.get(span.range.start) ?? '') + span.text);
    }
  }
  for (const [offset, text] of results) if (text.length <= 1) results.delete(offset);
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
  const marked = (paragraphId: string): string[] => {
    const units = base(layout, paragraphId).split('');
    for (const offset of resultsOf(paragraphId).keys())
      if (offset < units.length && units[offset] !== REMOVED_COPY_UNIT) units[offset] = ATOM;
    return units;
  };
  return {
    markedText: (_layout, paragraphId) => marked(paragraphId).join(''),
    resultAt: (paragraphId, offset) => resultsOf(paragraphId).get(offset) ?? null,
    spelledText: (_layout, paragraphId) => {
      const results = resultsOf(paragraphId);
      return marked(paragraphId)
        .map((unit, offset) => (unit === ATOM ? (results.get(offset) ?? unit) : unit))
        .join('');
    },
  };
}

const textByLayout = new WeakMap<SemanticLayout, ReadonlyMap<string, string | null>>();

/**
 * Ordinary w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31) in a large body
 * selection. Read the fragments once, without building paragraph, field and
 * deleted-range indexes for every table cell. Use the complete reader for
 * mixed lines, hidden text, repeats, and w:fldChar (CT_FldChar, §17.16.18).
 */
export function bodyCopyText(layout: SemanticLayout, fallback: ParagraphText): ParagraphText {
  const values = textByLayout.get(layout) ?? drainLayoutSteps(bodyCopyTextSteps(layout));
  return (source, id) => values.get(id) ?? fallback(source, id);
}

// Schedule this in small idle slices for a large selection. Keep the
// fallback reader local to each copy, including its revision view.
export function* bodyCopyTextSteps(layout: SemanticLayout) {
  const prior = textByLayout.get(layout);
  if (prior) return prior;
  const values = new Map<string, string | null>();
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
      let text = values.get(id);
      if (text === null) continue;
      text ??= '';
      for (const line of fragment.lines) {
        if (
          line.drawings?.length ||
          line.deletedRanges?.length ||
          line.range.start !== text.length
        ) {
          text = null;
          break;
        }
        for (const span of line.spans) {
          if (
            span.fieldAtom ||
            span.projected ||
            span.unsupported ||
            span.range.start !== text.length ||
            span.range.end - span.range.start !== span.text.length ||
            span.text.includes('\u00ad')
          ) {
            text = null;
            break;
          }
          text += span.text;
        }
        if (text === null || text.length !== line.range.end) {
          text = null;
          break;
        }
      }
      values.set(id, text);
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
