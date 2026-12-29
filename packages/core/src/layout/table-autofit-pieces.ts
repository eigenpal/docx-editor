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
import { bidiPieces } from './rtl-paragraph.ts';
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
