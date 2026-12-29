// The mark styles and the baseline floor of a paragraph, with the box that a lone picture bullet
// definition reserves on the first body line (`w:numPicBullet`, CT_NumPicBullet, ECMA-376 Part 1
// 17.9.20).
//
// The standard does not size that line. An empty paragraph with automatic single spacing
// (`w:spacing`, CT_Spacing, 17.3.1.33) takes the taller of the whole box and the line of its
// inherited run style (17.7.2). The box adds no descent, and the mark's own `w:rPr` (CT_ParaRPr,
// 17.3.1.29) does not size the line. With content or another line spacing, the box stands on the
// baseline and the descent stays below it.

import type { OoxmlProperty } from '../store/store/tree-op-types.ts';
import type { ParagraphFlowOptions } from './paragraph-flow-options.ts';
import { paragraphMarkStyles, type ParagraphMarkStyles } from './paragraph-mark-styles.ts';
import { SINGLE_LINE_SPACING, type ParagraphLineSpacing } from './paragraph-style.ts';
import { lineBoxMetrics } from './run-text-effect-extent.ts';
import type { TextMeasurer } from './semantic-records.ts';

/** What the break knows about the paragraph before its first line. */
export interface FirstLineState {
  /** The break still owns the paragraph's first-line slot. */
  readonly slotOpen: boolean;
  /** The break has pieces to place. */
  readonly hasContent: boolean;
  /** The paragraph projects nothing: no piece, no removed content, and no change site. */
  readonly untouched: boolean;
}

/** The styles of {@link paragraphMarkStyles}, and the least baseline of the first line. */
export interface FirstLineMarkStyles extends ParagraphMarkStyles {
  readonly baselineFloor: number;
}

function isAutomaticSingle(lineSpacing: ParagraphLineSpacing): boolean {
  return (
    lineSpacing.rule === 'auto' &&
    lineSpacing.value === SINGLE_LINE_SPACING.value &&
    lineSpacing.gridPitch === undefined
  );
}

/** Resolve the mark styles of one paragraph break and the baseline floor of its first line. */
export function firstLineMarkStyles(
  flow: ParagraphFlowOptions | undefined,
  inheritedRunProperties: readonly OoxmlProperty[],
  measurer: TextMeasurer,
  lineSpacing: ParagraphLineSpacing,
  { slotOpen, hasContent, untouched }: FirstLineState
): FirstLineMarkStyles {
  const boxHeight =
    slotOpen && untouched && isAutomaticSingle(lineSpacing)
      ? flow?.openingLineBoxHeight
      : undefined;
  const styles = paragraphMarkStyles(
    boxHeight === undefined
      ? (flow?.markRunProperties ?? inheritedRunProperties)
      : inheritedRunProperties,
    inheritedRunProperties,
    flow?.themeFonts,
    measurer,
    hasContent
  );
  if (boxHeight === undefined) {
    return { ...styles, baselineFloor: slotOpen ? (flow?.firstLineMinimumBaseline ?? 0) : 0 };
  }
  // The floor grows the line and its baseline alike, so it holds only what the line lacks.
  const { height, baseline } = lineBoxMetrics(measurer, styles.empty);
  return { ...styles, baselineFloor: baseline + Math.max(0, boxHeight - height) };
}
