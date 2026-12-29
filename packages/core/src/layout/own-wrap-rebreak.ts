// The second break of a paragraph beside its own floating objects.
//
// DOM-free. ECMA-376 Part 1: the text of a w:tc (CT_Tc, §17.4.65) wraps beside a wp:anchor
// (CT_Anchor, §20.4.2.3) with wp:wrapSquare (CT_WrapSquare, §20.4.2.17). The standard does not say
// which height of a line meets the square. A line starts in small text, and a larger w:sz
// (CT_HpsMeasure, §17.3.2.38) can follow that has room in the column. When only the larger height
// reaches the square, the whole line wraps at that height: the text before the larger run breaks
// again in the narrow passage. The line then keeps the metrics of the text it holds.
//
// The breaker places text in one pass, so it finds the taller word after the earlier text. That
// word moves to the next line, and this module breaks the paragraph again with a height for wrap
// only on the line the word left. The object keeps its place: only squares that a cell places from
// the paragraph or the margin (wp:positionV, CT_PosV, §20.4.2.11) count, never from a line.

import { PAGE_BREAK_CHAR } from '@docx-editor.dev/core/store';
import { BREAK_AFTER_DASH, isBreakingSpaceUnit } from './cjk-line-break.ts';
import { mergeAvailableIntervalsAtY, type ExclusionZone } from './drawing-exclusion.ts';
import { coversLine } from './leading-tab-word.ts';
import type { TocParagraphFlowOptions } from './paragraph-flow-options.ts';
import type { ParagraphOwnAnchorStarts } from './paragraph-own-anchors.ts';
import type { createParagraphOwnZones } from './paragraph-own-zones.ts';
import { applyLineSpacing, type ParagraphLineSpacing } from './paragraph-style.ts';
import {
  growLineMetrics,
  isHeightlessSpan,
  lineBandText,
  runLineBox,
  type PendingLine,
} from './pending-line.ts';
import { displayText } from './run-style.ts';
import { styleForFontSlot } from './script-itemization.ts';
import type { StyleSpanRecord, TextMeasurer } from './semantic-records.ts';
import { rebreakForEarlierOwnBands } from './top-and-bottom-earlier-lines.ts';
import type { WrapBreakSpace } from './wrap-break-space.ts';

/** The most lines of one paragraph that break again at a taller height. */
const MAX_GROWN_LINES = 4;
const TOLERANCE_PT = 0.001;

interface LineBox {
  height: number;
  baseline: number;
}

interface OwnWrapRebreak {
  readonly lines: readonly PendingLine[];
  readonly flow: TocParagraphFlowOptions | undefined;
  readonly anchors: ParagraphOwnAnchorStarts;
  readonly ownZones: ReturnType<typeof createParagraphOwnZones>;
  /** Every zone that the paragraph's lines wrap beside, its own included. */
  readonly zones: () => readonly ExclusionZone[];
  readonly column: Pick<WrapBreakSpace, 'left' | 'right' | 'mirrored'>;
  readonly lineSpacing: ParagraphLineSpacing;
  readonly measurer: TextMeasurer;
  readonly rebreak: (flow: TocParagraphFlowOptions) => readonly PendingLine[];
}

/**
 * Break the paragraph again when its own objects change lines that the first break already placed.
 * Returns the new lines, or null when the first break stands.
 */
export function rebreakForOwnWraps(options: OwnWrapRebreak): readonly PendingLine[] | null {
  const { anchors, flow } = options;
  // Only a band that wraps text moves lines: a story that ignores its anchors' wrap has none.
  if (!flow || flow.cellAnchorScope?.anchorsWrapText === false) return null;
  if (anchors.paragraphFramedTopAndBottom.size > 0)
    return flow.ownBandsFromFirstLine !== undefined
      ? null
      : rebreakForEarlierOwnBands({
          lines: options.lines,
          zones: options.ownZones.topAndBottom(),
          starts: anchors.paragraphFramedTopAndBottom,
          flow,
          rebreak: options.rebreak,
        });
  return rebreakGrownCellLines(options, flow);
}

/** Break again each line that a taller word on it would narrow, from the first such line on. */
function rebreakGrownCellLines(
  options: OwnWrapRebreak,
  flow: TocParagraphFlowOptions
): readonly PendingLine[] | null {
  const { anchors } = options;
  if (
    // An `exact` w:lineRule (ST_LineSpacingRule, §17.18.48) gives every line one height.
    options.lineSpacing.rule === 'exact' ||
    flow.wrapHeightFloors !== undefined ||
    flow.anchorCellBox == null ||
    flow.cellAnchorScope?.inTableCell !== true ||
    flow.storyOwnAnchor !== undefined ||
    options.column.mirrored ||
    anchors.wrap.size === 0 ||
    anchors.topAndBottom.size > 0 ||
    options.lines.length < 2
  )
    return null;
  const own = options.ownZones.forLine(false);
  if (own.length === 0 || !own.every((zone) => zone.cellPlaced)) return null;
  const zones = options.zones();
  if (!zones.every((zone) => zone.input.mode === 'square' && !zone.sourceKind)) return null;

  let settled: readonly PendingLine[] | null = null;
  const floors = new Map<number, LineBox>();
  while (floors.size < MAX_GROWN_LINES) {
    const lines = settled ?? options.lines;
    const grown = firstGrownLine(options, lines, own, zones, floors);
    if (!grown) break;
    floors.set(lines[grown.index]!.start, grown.box);
    const next = options.rebreak({
      ...flow,
      tocLinkStyleRanges: flow.tocLinkStyleRanges,
      wrapHeightFloors: new Map(floors),
    });
    if (!endsEarlierInPlace(lines[grown.index]!, next[grown.index])) break;
    settled = next;
  }
  return settled;
}

/** Whether the new break of a line keeps its place and some of its text, and gives up the rest. */
function endsEarlierInPlace(before: PendingLine, after: PendingLine | undefined): boolean {
  return (
    after !== undefined &&
    after.start === before.start &&
    after.end > after.start &&
    after.end < before.end &&
    (after.exclusionSkipBefore ?? 0) <= (before.exclusionSkipBefore ?? 0) + TOLERANCE_PT
  );
}

/**
 * The first line whose own text clears the squares, but whose next word fits the column and
 * reaches a square with its height. The word is on the next line for that height alone.
 */
function firstGrownLine(
  options: OwnWrapRebreak,
  lines: readonly PendingLine[],
  own: readonly ExclusionZone[],
  zones: readonly ExclusionZone[],
  floors: ReadonlyMap<number, LineBox>
): { readonly index: number; readonly box: LineBox } | null {
  const { column, lineSpacing, measurer } = options;
  const passages = (y: number, box: LineBox) =>
    mergeAvailableIntervalsAtY(y, zones, column.left, column.right, wrapHeight(lineSpacing, box));
  const lastBandTop = own.reduce((top, zone) => Math.max(top, zone.verticalBand.y), -Infinity);
  let top = options.flow?.paragraphStartY ?? 0;
  for (let index = 0; index + 1 < lines.length; index += 1) {
    const line = lines[index]!;
    const next = lines[index + 1]!;
    const y = top + (line.exclusionSkipBefore ?? 0) + TOLERANCE_PT;
    if (y >= lastBandTop) return null;
    top += line.height + (line.exclusionSkipBefore ?? 0);
    // Measure only the lines just above a band. A line with the next word on it is never taller
    // than the two lines together.
    const reach = y + line.height + next.height;
    if (!own.some(({ verticalBand }) => verticalBand.y > y && verticalBand.y < reach)) continue;
    if (floors.has(line.start) || !isPlainWrappedLine(line)) continue;
    if (next.start !== line.end || next.drawings.length > 0) continue;

    const word = openingWord(next.spans);
    const opening = openingWord(line.spans);
    if (word.length === 0 || opening.length === 0) continue;
    const pen = rightOf(line.spans);
    if (pen + rightOf(word) - word[0]!.box.x > column.right + TOLERANCE_PT) continue;

    const box = textBox(line.spans, measurer);
    const start = opening[0]!.box.x;
    if (!coversLine(passages(y, box), start, column.right)) continue;
    const grown = textBox(word, measurer, box);
    const narrowed = passages(y, grown);
    const passage = narrowed[0];
    if (narrowed.length !== 1 || !passage || passage.start > start + TOLERANCE_PT) continue;
    const edge = passage.end + TOLERANCE_PT;
    if (rightOf(opening) > edge) continue;
    if (line.spans.some((span) => !isHeightlessSpan(span) && span.box.x + span.box.width > edge))
      return { index, box: grown };
  }
  return null;
}

/** A line of text alone that wrapped: tabs, breaks, equations, and objects keep their first break. */
function isPlainWrappedLine(line: PendingLine): boolean {
  return (
    !line.manualBreakAfter &&
    !line.pageBreakAfter &&
    !line.columnBreakAfter &&
    !line.penMoved &&
    line.drawings.length === 0 &&
    line.spans.every(
      (span) =>
        !span.text.includes('\t') &&
        !span.text.includes(PAGE_BREAK_CHAR) &&
        !span.equation &&
        !span.unsupported &&
        !span.wrapAdvanceBefore
    )
  );
}

/** The spans of the word that opens a line, across run seams. Empty when white space opens it. */
function openingWord(spans: readonly StyleSpanRecord[]): readonly StyleSpanRecord[] {
  let count = 0;
  for (const span of spans) {
    if (isHeightlessSpan(span) || span.equation || span.unsupported) break;
    count += 1;
    if (endsWord(span.text)) break;
  }
  return spans.slice(0, count);
}

function endsWord(text: string): boolean {
  return (
    isBreakingSpaceUnit(text.charCodeAt(text.length - 1)) || BREAK_AFTER_DASH.has(text.at(-1)!)
  );
}

function rightOf(spans: readonly StyleSpanRecord[]): number {
  return spans.reduce((right, span) => Math.max(right, span.box.x + span.box.width), -Infinity);
}

/** The face extents of the text in `spans`, joined to `base`. Spaces take no height. */
function textBox(
  spans: readonly StyleSpanRecord[],
  measurer: TextMeasurer,
  base: Readonly<LineBox> = { height: 0, baseline: 0 }
): LineBox {
  const box = { height: base.height, baseline: base.baseline };
  for (const span of spans) {
    if (isHeightlessSpan(span)) continue;
    const style = styleForFontSlot(span.style, span.fontSlot);
    const metrics = measurer.lineMetrics(style, lineBandText(span, displayText(span.text, style)));
    growLineMetrics(box, runLineBox(metrics, style));
  }
  return box;
}

/**
 * The height of a text line that a square meets, with its w:spacing (CT_Spacing, §17.3.1.33).
 * It must agree with `height` of `createLineExclusionProbe`, which breaks the lines.
 */
function wrapHeight(spacing: ParagraphLineSpacing, box: LineBox): number {
  return spacing.wrapsContentOnly && spacing.gridPitch === undefined
    ? box.height
    : applyLineSpacing(spacing, box.height, box.baseline).height;
}
