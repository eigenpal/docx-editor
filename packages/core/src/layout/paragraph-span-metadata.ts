import { markupMetadata, paragraphMarkOf } from './paragraph-markup-metadata.ts';
import type { FieldAwarePiece } from './field-pieces.ts';
import type { RevisionAttribution } from './revision-projection.ts';
import { fitTextGroupOf, fitTextSpanMarker } from './fit-text-groups.ts';
import { isFormFieldPlaceholder, formFieldPlaceholderMarker } from './fixed-width-spaces.ts';
import { styleForFontSlot } from './script-itemization.ts';
import type { StyleSpanRecord } from './semantic-records.ts';
import { isSplittableSpan, splitSpanParts } from './span-parts.ts';
import { syntheticBoldParts } from './synthetic-bold.ts';
import type { TextMeasurer } from './text-measurer.ts';

/** The metadata of a piece that carries none: one shared, frozen answer for most spans. */
export const NO_SPAN_METADATA: Readonly<Record<string, never>> = Object.freeze({});

/** Preserve the projection and revision metadata of every published span. */
export const paragraphSpanMetadata = (
  piece: FieldAwarePiece
): {
  revisions?: readonly RevisionAttribution[];
  changeSites?: readonly RevisionAttribution[];
  fieldAtom?: FieldAwarePiece['fieldAtom'];
  noteSeparator?: FieldAwarePiece['noteSeparator'];
} => {
  if (
    piece.revisions === undefined &&
    piece.changeSites === undefined &&
    piece.fieldAtom === undefined &&
    !piece.noteSeparator &&
    fitTextGroupOf(piece) === undefined &&
    !isFormFieldPlaceholder(piece) &&
    !paragraphMarkOf(piece)
  )
    return NO_SPAN_METADATA;
  return {
    // A fitted group sets its own spacing; line adjustments read this marker to leave it alone.
    ...fitTextSpanMarker(piece),
    ...markupMetadata(piece),
    // The placeholder of an empty text form field is not white space at a line end.
    ...formFieldPlaceholderMarker(piece),
    ...(piece.revisions === undefined ? {} : { revisions: piece.revisions }),
    ...(piece.changeSites === undefined ? {} : { changeSites: piece.changeSites }),
    // Rides the same carrier for the same reason: only the paragraph walk knows an atom was a
    // field, and by paint time its result is indistinguishable from ordinary text.
    ...(piece.fieldAtom === undefined ? {} : { fieldAtom: piece.fieldAtom }),
    ...(piece.noteSeparator ? { noteSeparator: piece.noteSeparator } : {}),
  };
};

function boldParts(span: StyleSpanRecord, measurer: TextMeasurer) {
  const style = styleForFontSlot(span.style, span.fontSlot);
  if (isSplittableSpan(span)) {
    const parts = measurer.syntheticBoldParts?.(span.text, style);
    if (parts) return parts;
  }
  return measurer.syntheticBold?.(style) ? syntheticBoldParts(span.text) : [];
}

/**
 * Mark the spans of a finished line whose bold the measurer synthesizes. Only the measurer knows
 * the face, and paint, which adds the extra advance of that bold, has no measurer.
 *
 * Paint widens every character of a marked span and takes the extra back from U+0020 and U+00A0
 * only, so a marked span holds no other blank: synthesized bold leaves a blank's advance alone.
 * Such a blank, U+3000 for one, splits off into an unmarked span of its own. A span that cannot
 * split, such as a field result, stays whole.
 */
export function markSyntheticBoldSpans(
  line: { readonly spans: StyleSpanRecord[] },
  measurer: TextMeasurer
): void {
  let spans: StyleSpanRecord[] | undefined;
  for (let index = 0; index < line.spans.length; index++) {
    const span = line.spans[index]!;
    // A span that is not bold, or already marked, has no parts to widen.
    if (!span.style.bold || span.syntheticBold) {
      spans?.push(span);
      continue;
    }
    const parts = boldParts(span, measurer);
    if (!parts.some((part) => part.widened)) {
      spans?.push(span);
      continue;
    }
    spans ??= line.spans.slice(0, index);
    if (parts.length === 1 || !isSplittableSpan(span)) {
      spans.push({ ...span, syntheticBold: true });
      continue;
    }
    const split = splitSpanParts(span, parts, measurer);
    for (let part = 0; part < split.length; part++)
      spans.push(parts[part]!.widened ? { ...split[part]!, syntheticBold: true } : split[part]!);
  }
  if (!spans) return;
  line.spans.length = 0;
  for (const span of spans) line.spans.push(span);
}
