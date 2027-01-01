import { layoutRuby } from './ruby-layout.ts';
import { measureInlineDrawing } from './drawing-layout.ts';
import { createEquationLayouter } from './equation-layout.ts';
// The pieces an autofit minimum measures, prepared as line breaking prepares them.
import type { OoxmlNode } from '@docx-editor.dev/core/store';
import { doubleBalancedTracking } from './balanced-character-tracking.ts';
import { widenBalancedSpaces } from './balanced-space-widths.ts';
import { bidiSourceBoundaries } from './bidi-piece-coalescing.ts';
import { trackCharacterGrid } from './character-grid-tracking.ts';
import type { CjkParagraphTypography } from './cjk-typography.ts';
import { returnUncoveredHintedText } from './east-asia-hint-coverage.ts';
import type { FieldAwarePiece } from './field-pieces.ts';
import { fitTextGroups } from './fit-text-groups.ts';
import { isolateFixedWidthSpaces } from './fixed-width-spaces.ts';
import { hintedBulletSurplus } from './hinted-bullet-reserve.ts';
import { bidiPieces } from './rtl-paragraph.ts';
import type { ResolvedRunStyle } from './run-style.ts';
import { sizeScriptRuns } from './script-sizing.ts';
import type { TextMeasurer } from './semantic-records.ts';

/**
 * The bidi pass gives each piece the shaping and joining context line breaking measures with;
 * an unshaped complex-script word measures far wider than it paints. Fitted text takes its
 * stated width here as in line breaking, balanced spaces their balanced width,
 * balanced full-width text its doubled spacing, and text on a character grid its pitch.
 */
export function autofitPieces(
  projected: FieldAwarePiece[],
  paragraph: OoxmlNode,
  rtl: boolean,
  typography: CjkParagraphTypography,
  measurer: TextMeasurer
): FieldAwarePiece[] {
  const bidi = bidiPieces(
    returnUncoveredHintedText(projected, measurer),
    rtl,
    bidiSourceBoundaries(paragraph),
    true
  );
  const balanced = doubleBalancedTracking(
    widenBalancedSpaces(
      fitTextGroups(isolateFixedWidthSpaces(sizeScriptRuns(bidi, measurer)), measurer),
      typography,
      measurer
    ),
    typography
  );
  return trackCharacterGrid(balanced, typography);
}

/**
 * The room that hinted bullets add to AutoFit widths, past their measured advances.
 *
 * A bullet in a run with `w:rFonts` `w:hint="eastAsia"` (CT_Fonts, ECMA-376 Part 1 §17.3.2.26;
 * ST_Hint, §17.18.41) counts as one em when a line is filled (`hinted-bullet-reserve.ts`). An
 * AutoFit column (w:tblLayout, CT_TblLayoutType, §17.4.52; ST_TblLayoutType, §17.18.87) takes its
 * content widths, so they hold the same em. Otherwise a label wraps in the column sized for it.
 * The standard defines the hint for font slots only, so this is an observed layout rule.
 */
export function autofitBulletRoom(measurer: TextMeasurer) {
  let line = 0;
  const of = (piece: FieldAwarePiece, text: string, face: ResolvedRunStyle): number =>
    hintedBulletSurplus(piece, text, face, measurer);
  return {
    /** The room of `text`, a part of `piece`. Text without a bullet adds none. */
    of,
    /**
     * Add a piece to the unwrapped line. The room stays apart from the line's own width, which
     * places tab stops. A stop places the text after its tab, so a tab ends the room before it.
     * A positional tab (w:ptab, CT_PTab, §17.3.3.23) has no stop, so the room before it stays.
     */
    place(piece: FieldAwarePiece, face: ResolvedRunStyle): void {
      if (piece.positionalTab) return;
      const tab = piece.text.lastIndexOf('\t');
      if (tab >= 0) line = 0;
      line += of(piece, tab < 0 ? piece.text : piece.text.slice(tab + 1), face);
    },
    /** Set the room of the unwrapped line, after a tab stop absorbs a part of it. */
    keep(room: number): void {
      line = room;
    },
    /** End the unwrapped line, and return its room. */
    end(): number {
      const room = line;
      line = 0;
      return room;
    },
  };
}

/** An inline object does not break inside its own box. */
export function autofitObjectWidth(measurer: TextMeasurer) {
  let equation: ReturnType<typeof createEquationLayouter> | undefined;
  return (piece: FieldAwarePiece) => {
    if (piece.ruby) return layoutRuby(piece.ruby, measurer).geometry.box.width;
    if (piece.inlineDrawing) return measureInlineDrawing(piece.inlineDrawing.projection).totalWidth;
    if (piece.equation) {
      equation ??= createEquationLayouter(measurer);
      return equation(piece.equation, piece.style, piece.equationLayout).geometry.box.width;
    }
    return undefined;
  };
}
