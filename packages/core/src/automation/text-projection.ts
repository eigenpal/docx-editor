// Text projections for automation reads and searches.
//
// Model offsets always include every addressable segment. A projection can show text that the
// model does not address one-for-one. Every visible match still maps to one editable model range.

import type { AutomationTextProjection } from './operations.ts';
import type { OoxmlParagraphNode } from '../store/package/ooxml-tree.ts';
import {
  hiddenRevisionSpans,
  hideInsertionSpansFromPieces,
} from '../store/store/revision-text-view.ts';
import { LINE_BREAK_TEXT } from '../store/store/tree-op-inline-elements.ts';
import { withBreakReadText } from '../store/store/paragraph-model-text.ts';
import {
  identityProjection,
  projectionFromPieces,
  visibleParagraphPieces,
  type ProjectedParagraphText,
  type VisiblePiece,
} from '../store/store/text-projection.ts';

export { hideInsertionSpansFromPieces, type RawSpan } from '../store/store/revision-text-view.ts';
export {
  identityProjection,
  projectionFromPieces,
  projectVisibleParagraphText,
  visibleParagraphPieces,
  type ProjectedParagraphText,
  type VisiblePiece,
} from '../store/store/text-projection.ts';

/**
 * A manual line break reads as `\v`, the character a write uses for one, so text read from a
 * paragraph can be written back. The store's model text spells it `\n`; both are one UTF-16
 * unit, so every offset in the projection stays the same.
 */
function withLineBreakText(
  readText: string,
  pieces: readonly VisiblePiece[]
): readonly VisiblePiece[] {
  return pieces.map((piece) => {
    if (!piece.text.includes('\n')) return piece;
    // A piece that shows its model text one-for-one takes each break's spelling from the
    // model. A field result shows text of its own, where every break is a line break.
    const identity = piece.text.length === piece.rawEnd - piece.rawStart && !piece.resultRuns;
    const text = identity
      ? piece.text.replaceAll('\n', (_char, index: number) => readText[piece.rawStart + index]!)
      : piece.text.replaceAll('\n', LINE_BREAK_TEXT);
    return { ...piece, text };
  });
}

/**
 * Build the projection once for one immutable paragraph node.
 *
 * `original` hides pending insertions and move destinations. `noMarkup` hides pending deletions
 * and move sources (`w:del` and `w:moveFrom`, CT_RunTrackChange, ECMA-376 Part 1 §17.13.5.14 and
 * §17.13.5.22), including deleted text inside a field's saved result. A field, equation, or other
 * atom that a revision covers whole is hidden whole. Offsets still map back to the model.
 */
export function projectParagraphText(
  paragraph: OoxmlParagraphNode,
  rawText: string,
  projection: AutomationTextProjection
): ProjectedParagraphText {
  const readText = withBreakReadText(paragraph, rawText);
  if (projection === 'model') return identityProjection(readText);
  const view = projection === 'noMarkup' ? 'current' : projection;
  const base = visibleParagraphPieces(paragraph, rawText, view);
  const hidden = hiddenRevisionSpans(paragraph, view);
  if (hidden.length === 0) return projectionFromPieces(withLineBreakText(readText, base));
  const pieces = hideInsertionSpansFromPieces(base, hidden);
  return projectionFromPieces(withLineBreakText(readText, pieces));
}

/**
 * A paragraph as if every pending revision were accepted (`current`, the `noMarkup` projection)
 * or rejected (`original`, the `original` projection).
 */
export function projectReviewedParagraphText(
  paragraph: OoxmlParagraphNode,
  rawText: string,
  version: 'original' | 'current'
): ProjectedParagraphText {
  return projectParagraphText(paragraph, rawText, version === 'current' ? 'noMarkup' : 'original');
}

/** Whether a value names a text projection. A missing value means the `allMarkup` default. */
export function isTextProjection(value: unknown): value is AutomationTextProjection | undefined {
  return (
    value === undefined ||
    value === 'allMarkup' ||
    value === 'original' ||
    value === 'noMarkup' ||
    value === 'model'
  );
}
