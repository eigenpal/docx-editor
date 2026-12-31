// The text of a paragraph as one review view shows it.
//
// Pending revisions keep both halves in the model text. A view that shows the accepted or the
// original text hides one half, and every offset still maps back to the model.

import type { FieldResultTextView } from '../package/field-result-text.ts';
import type { OoxmlNode, OoxmlParagraphNode } from '../package/ooxml-tree.ts';
import {
  projectionFromPieces,
  projectVisibleParagraphText,
  visibleParagraphPieces,
  type ProjectedParagraphText,
  type VisiblePiece,
} from './text-projection.ts';
import { paragraphOffsetIndex } from './tree-op-segments.ts';

export interface RawSpan {
  readonly start: number;
  readonly end: number;
}

function clippedIdentityPiece(
  piece: VisiblePiece,
  start: number,
  end: number
): VisiblePiece | null {
  if (start >= end) return null;
  return {
    text: piece.text.slice(start - piece.rawStart, end - piece.rawStart),
    rawStart: start,
    rawEnd: end,
    // A clipped symbol is still a symbol, which search never matches.
    ...(piece.symbol ? { symbol: true as const } : {}),
    ...(piece.symbol && piece.symbolDisplays ? { symbolDisplays: piece.symbolDisplays } : {}),
  };
}

/** Remove sorted hidden spans from sorted visible pieces with one forward-only cursor. */
export function hideInsertionSpansFromPieces(
  pieces: readonly VisiblePiece[],
  hidden: readonly RawSpan[]
): VisiblePiece[] {
  const shown: VisiblePiece[] = [];
  let hiddenIndex = 0;
  for (const piece of pieces) {
    while (hiddenIndex < hidden.length && hidden[hiddenIndex]!.end <= piece.rawStart) {
      hiddenIndex += 1;
    }
    const rawLength = piece.rawEnd - piece.rawStart;
    // A field result is one atom even when its text happens to be one character long, and it
    // must keep its result runs and symbol offsets whole.
    if (piece.text.length !== rawLength || piece.resultRuns || piece.symbolOffsets) {
      // Whole-atom revision wrappers are hidden here. Insertions inside a field result are
      // removed while its cached result text is built.
      const span = hidden[hiddenIndex];
      if (!span || span.start >= piece.rawEnd) shown.push(piece);
      continue;
    }

    let rawCursor = piece.rawStart;
    while (hiddenIndex < hidden.length) {
      const span = hidden[hiddenIndex]!;
      if (span.end <= rawCursor) {
        hiddenIndex += 1;
        continue;
      }
      if (span.start >= piece.rawEnd) break;
      const visible = clippedIdentityPiece(piece, rawCursor, Math.min(span.start, piece.rawEnd));
      if (visible) shown.push(visible);
      rawCursor = Math.max(rawCursor, span.end);
      if (span.end <= piece.rawEnd) hiddenIndex += 1;
      if (rawCursor >= piece.rawEnd) break;
    }
    const tail = clippedIdentityPiece(piece, rawCursor, piece.rawEnd);
    if (tail) shown.push(tail);
  }
  return shown;
}

/** Pending insertions and move destinations are absent from the original review view. */
const INSERTED_KINDS: ReadonlySet<string> = new Set(['revisionInsert', 'revisionMoveTo']);
/** Pending deletions and move sources are absent once every revision is accepted. */
const REMOVED_KINDS: ReadonlySet<string> = new Set(['revisionDelete', 'revisionMoveFrom']);

/**
 * Sorted, merged model spans of the pending revisions that `view` hides: deletions and move
 * sources in `current`, insertions and move destinations in `original`, none in `allMarkup`.
 */
export function hiddenRevisionSpans(
  paragraph: OoxmlParagraphNode,
  view: FieldResultTextView
): readonly RawSpan[] {
  if (view === 'allMarkup') return [];
  const kinds = view === 'current' ? REMOVED_KINDS : INSERTED_KINDS;
  // Built for the first revision only: most paragraphs have none.
  let index: ReturnType<typeof paragraphOffsetIndex> | undefined;
  const found: RawSpan[] = [];
  const visit = (node: OoxmlNode, depth: number): void => {
    if (depth > 64 || node.kind === 'textValue') return;
    if (kinds.has(node.kind)) {
      const span = (index ??= paragraphOffsetIndex(paragraph)).spanOf(node);
      if (span && span.end > span.start) found.push({ start: span.start, end: span.end });
      return;
    }
    for (const child of node.children) visit(child, depth + 1);
  };
  visit(paragraph, 0);
  found.sort((left, right) => left.start - right.start || right.end - left.end);

  const merged: { start: number; end: number }[] = [];
  for (const span of found) {
    const previous = merged[merged.length - 1];
    if (previous && span.start <= previous.end) previous.end = Math.max(previous.end, span.end);
    else merged.push({ ...span });
  }
  return merged;
}

/** `paragraph`'s text without the pending revisions that `view` hides. */
export function projectRevisionViewText(
  paragraph: OoxmlParagraphNode,
  rawText: string,
  view: FieldResultTextView
): ProjectedParagraphText {
  const hidden = hiddenRevisionSpans(paragraph, view);
  if (hidden.length === 0) return projectVisibleParagraphText(paragraph, rawText, view);
  const pieces = visibleParagraphPieces(paragraph, rawText, view);
  return projectionFromPieces(hideInsertionSpansFromPieces(pieces, hidden));
}
