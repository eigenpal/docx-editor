// Which line an anchored drawing lands on, predicted before the paragraph is placed.
//
// `synthesizeParagraphWrapExclusionZones` and `zoneApplies` need an anchor's line start
// while that line is still being built, so this walks the pieces once with the placement
// loop's own word state — the SAME open decision (`lineOpenDecisionAt`) and the same
// mid-word carry — and reports where each anchor offset would land. Any rule the two
// loops do not share puts the predicted start one character off, and text then wraps
// around a hole one line early: a veto-less probe did exactly that whenever a closing
// mark wrapped down with its carrier.
//
// It stays an ESTIMATE on the paths it has always approximated: the oversized-word chop
// and horizontal float passages are placement-time decisions this pass cannot see.

import { automaticTextGap } from './cjk-automatic-spacing.ts';
import { fieldResultMayCut, followsInSource } from './field-result-text.ts';
import { breaksAtCharacters, DEFAULT_CJK_TYPOGRAPHY } from './cjk-typography.ts';
import { PAGE_BREAK_CHAR } from '@docx-editor.dev/core/store';
import { pageBreakYieldsToLineBreak } from './page-break-before-line-break.ts';
import type { FieldAwarePiece } from './field-projection.ts';
import { wordBoundaries } from './cjk-line-break.ts';
import type { CjkParagraphBreaks } from './cjk-paragraph-breaks.ts';
import { canHangCjkPunctuation } from './cjk-spacing.ts';
import { paragraphFinalAt } from './paragraph-hanging-punctuation.ts';
import type { CjkParagraphTypography } from './cjk-typography.ts';
import { measureInlineDrawing } from './drawing-layout.ts';
import { isLayoutOwnedPiece } from './layout-owned-piece.ts';
import { styleForFontSlot } from './script-itemization.ts';
import type { EquationSpanRecord } from './equation-layout.ts';
import type { TextMeasurer } from './semantic-records.ts';
import { displayText } from './run-style.ts';
import { isFormFieldPlaceholder } from './fixed-width-spaces.ts';
import { legacyCheckboxAdvancePt } from './field-pieces.ts';
import { isAnchorPlaceholder } from './paragraph-piece-metrics.ts';
import { clipWordEnd, isCollapsibleLineEndWhitespace } from './line-end-whitespace.ts';
import { fittedLineOpenDecision } from './fit-text-groups.ts';
import { hintedBulletSurplus } from './hinted-bullet-reserve.ts';
import { closingMarkSpaces } from './spaces-before-closing-mark.ts';

/** Model offset of the first character of the line each anchor start falls on. */
export function anchorLineStartsByModelOffset(input: {
  readonly cjkBreaks?: CjkParagraphBreaks | null;
  readonly seamNaturalWidths?: ReadonlyMap<FieldAwarePiece, number>;
  readonly typography?: CjkParagraphTypography;
  readonly pieces: readonly FieldAwarePiece[];
  readonly measurer: TextMeasurer;
  readonly available: number;
  readonly firstLineOffset: number;
  readonly anchorStarts: readonly number[];
  readonly equationLayoutOf: (piece: FieldAwarePiece) => EquationSpanRecord | null;
  /** A table cell: placement keeps a page break on its line, so the probe does too. */
  readonly pageBreaksIgnored?: boolean;
}): Map<number, number> {
  const { pieces, measurer, available, firstLineOffset, anchorStarts, equationLayoutOf } = input;
  const out = new Map<number, number>();
  if (anchorStarts.length === 0) return out;
  const paragraphFinal = paragraphFinalAt(pieces);
  let probeLineStart = pieces[0]?.start ?? 0;
  const lineStarts = [probeLineStart];
  let probeWidth = 0;
  let probeLineIndex = 0;
  // Mirrors the placement loop's word state — the same open decision (`lineOpenDecisionAt`)
  // and the same mid-word carry — so the probe's predicted line starts cannot diverge
  // from real placement on a kinsoku line. A veto-less probe put the predicted start
  // one character off whenever a closing mark wrapped down with its carrier, and
  // `zoneApplies` then keyed off the wrong line.
  let probeLastEmitted = '';
  let previousText: (FieldAwarePiece & { modelEnd: number }) | undefined;
  let probeWordStart = 0;
  let probeWordStartWidth = -1;
  const markSpaces = closingMarkSpaces<number>(input.cjkBreaks);
  const probeLineOffset = (): number => (probeLineIndex === 0 ? firstLineOffset : 0);
  // What the hinted bullets on the line reserve past their advance (`hinted-bullet-reserve.ts`),
  // and what they reserved where the current word opened.
  let probeReserved = 0;
  let probeWordReserved = 0;
  const probeLineAvail = (reserved = probeReserved): number =>
    Math.max(1, available - probeLineOffset() - reserved);
  const closeProbeLine = (nextStart: number): void => {
    probeLineStart = nextStart;
    lineStarts.push(nextStart);
    probeWidth = 0;
    probeReserved = 0;
    previousText = undefined;
    probeLineIndex += 1;
  };
  for (const [pieceIndex, piece] of pieces.entries()) {
    // A wp:anchor (CT_Anchor, ECMA-376 Part 1 §20.4.2.3) cannot push
    // its own attachment point onto the next line.
    if (isAnchorPlaceholder(piece)) continue;
    if (piece.unsupported) {
      const width = piece.unsupported.width;
      if (probeWidth > 0 && probeWidth + width > probeLineAvail()) closeProbeLine(piece.start);
      probeWidth += width;
      continue;
    }
    const equation = equationLayoutOf(piece);
    if (equation) {
      const width = equation.geometry.box.width;
      if (probeWidth > 0 && probeWidth + width > probeLineAvail()) closeProbeLine(piece.start);
      probeWidth += width;
      probeLastEmitted = '';
      previousText = undefined;
      probeWordStartWidth = -1;
      continue;
    }
    if (piece.inlineDrawing) {
      const width = measureInlineDrawing(piece.inlineDrawing.projection).totalWidth;
      if (probeWidth > 0 && probeWidth + width > probeLineAvail()) closeProbeLine(piece.start);
      probeWidth += width;
      probeLastEmitted = '';
      previousText = undefined;
      probeWordStartWidth = -1;
      continue;
    }
    if (
      piece.text === PAGE_BREAK_CHAR &&
      (input.pageBreaksIgnored || pageBreakYieldsToLineBreak(pieces, pieceIndex))
    )
      continue;
    if (piece.text === '\n' || piece.text === PAGE_BREAK_CHAR) {
      closeProbeLine(piece.end);
      continue;
    }
    const probePieceLayoutOwned = isLayoutOwnedPiece(piece);
    let consumed = 0;
    for (const boundary of input.cjkBreaks?.boundaries(piece) ??
      wordBoundaries(piece.text, !probePieceLayoutOwned)) {
      const candidate = piece.text.slice(consumed, boundary);
      if (candidate.length === 0) continue;
      const style = styleForFontSlot(piece.style, piece.fontSlot);
      const measure = (text: string): number => measurer.measure(displayText(text, style), style);
      const gap = () =>
        previousText &&
        (piece.projected
          ? // Line layout keeps a page number whole: no gap inside one piece of it.
            !(consumed > 0 && !fieldResultMayCut(piece)) && followsInSource(previousText, piece)
          : previousText.modelEnd === piece.start + consumed)
          ? automaticTextGap(
              previousText,
              { ...piece, text: candidate, style },
              input.typography ?? DEFAULT_CJK_TYPOGRAPHY,
              measurer
            )
          : 0;
      const modelStart = piece.start + consumed;
      const probeDecision = fittedLineOpenDecision(
        piece,
        consumed,
        probeLastEmitted,
        candidate,
        input.cjkBreaks
      );
      const opens = probeDecision === 'opens';
      if (opens) {
        probeWordStart = modelStart;
        probeWordStartWidth = probeWidth;
        probeWordReserved = probeReserved;
      }
      // Spaces and tabs fit the room that is there, as in line placement.
      const surplus = hintedBulletSurplus(piece, candidate, style, measurer);
      const ignoresReserve = candidate === '\t' || isCollapsibleLineEndWhitespace(candidate);
      const room = probeLineAvail(ignoresReserve ? 0 : probeReserved + surplus);
      let width =
        piece.fieldAtom?.formControl?.kind === 'checkbox'
          ? legacyCheckboxAdvancePt(measurer, piece.style)
          : (piece.noteAdvancePt ?? measure(piece.measureText ?? candidate));
      // A space that joins a no-break space keeps its advance, as in line placement. In a
      // group that opens its line the space hangs where it does not fit. Under character
      // wrapping, spaces take room (`breaksAtCharacters`).
      // So does a space before a full-width closing mark (`closingMarkSpaces`).
      const joinedEnd =
        (input.cjkBreaks?.joinedAt(piece, boundary) === true || markSpaces.held(piece, boundary)) &&
        probeWordStartWidth > 0;
      const keepsEnd = joinedEnd || breaksAtCharacters(input.typography ?? DEFAULT_CJK_TYPOGRAPHY);
      if (!probePieceLayoutOwned && piece.measureText === undefined && !keepsEnd) {
        const remaining = room - probeWidth - gap();
        const finalSpacing = paragraphFinal(pieceIndex, boundary) ? style.characterSpacingPt : 0;
        width = clipWordEnd(candidate, width, remaining, measure, finalSpacing)?.width ?? width;
        if (
          probeWidth > 0 &&
          !isFormFieldPlaceholder(piece) &&
          isCollapsibleLineEndWhitespace(candidate)
        )
          width = Math.min(width, Math.max(0, remaining));
      }
      const hangs =
        !markSpaces.clippedOn(probeLineIndex) &&
        (input.typography?.hangingPunctuation ?? input.typography?.overflowPunctuation) &&
        canHangCjkPunctuation(candidate, piece, room - probeWidth, width, measurer, {
          paragraphFinal: paragraphFinal(pieceIndex, boundary),
          policy: input.typography,
        });
      const fitWidth = (input.seamNaturalWidths?.get(piece) ?? width) + gap();
      if (!hangs && probeWidth > 0 && probeWidth + fitWidth > room) {
        if (probeDecision === 'forbidden' && probeWordStartWidth <= 0) {
          // Placement pushes the group out past the measure rather than opening a line
          // before it, so this probe line does not end here either.
        } else if (opens || probeWordStartWidth <= 0) {
          // A kinsoku group that opens the line is wider than it. Placement cuts it at its
          // last fitting character; the probe, which never chops, ends the line at this seam.
          closeProbeLine(modelStart);
        } else {
          // Mid-word overflow: placement carries the whole word down, so the next
          // probe line starts at the word start, not at this candidate.
          const carried = probeWidth - probeWordStartWidth;
          const carriedReserved = Math.max(0, probeReserved - probeWordReserved);
          closeProbeLine(probeWordStart);
          probeWidth = carried;
          probeReserved = carriedReserved;
        }
        probeWordStartWidth = 0;
        probeWordReserved = 0;
      }
      probeWidth += gap() + width;
      // The text after a tab starts at its stop, wherever the text before it ends.
      probeReserved = candidate === '\t' ? 0 : probeReserved + surplus;
      markSpaces.placed(probeLineIndex, piece, boundary, candidate, width, measure);
      previousText = {
        ...piece,
        text: candidate,
        style,
        modelEnd: piece.projected ? piece.end : piece.start + boundary,
      };
      probeLastEmitted = candidate;
      consumed = boundary;
    }
  }
  for (const anchorStart of anchorStarts) {
    // Resolve after mid-word carries have finalized line starts. Eager assignment
    // retained a stale line for carried anchors and overwrote a piece-start anchor
    // with the final line of every multi-line piece.
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (lineStarts[mid]! <= anchorStart) low = mid;
      else high = mid - 1;
    }
    out.set(anchorStart, lineStarts[low]!);
  }
  return out;
}
