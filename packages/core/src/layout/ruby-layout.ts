// Both painters place this inline object from the same measured baselines.
import { eastAsiaRunsOfSegments } from './script-itemization.ts';
import { segmentGraphemes } from './grapheme.ts';
import { displayText, measureDisplayText, type ResolvedRunStyle } from './run-style.ts';
import type { LayoutBox, TextMeasurer } from './semantic-records.ts';
import type { RubyProjection, RubyTextRun } from './ruby-projection.ts';

/** One run in a phonetic guide. Coordinates are relative to the group in points. @public */
export interface RubyRunRecord {
  /** The word or its pronunciation. */
  readonly level: 'base' | 'guide';
  /** The original text of this part of the level. */
  readonly text: string;
  /** Effective formatting after the size overrides for this level. */
  readonly style: ResolvedRunStyle;
  /** Position and size in points relative to the group's top left corner. */
  readonly box: LayoutBox;
  /** The box includes this clockwise quarter turn for a vertical guide. */
  readonly rotated?: true;
  /** Distance in points from the run's top to its baseline before rotation. */
  readonly baseline: number;
}

/** Geometry of a phonetic guide and its base text, selected as a unit. @public */
export interface RubySpanRecord {
  /** Group size and distance to the base text baseline, in points. */
  readonly geometry: { readonly box: LayoutBox; readonly baseline: number };
  /** Complete pronunciation in reading order. Empty when no guide is visible. */
  readonly guideText: string;
  /** Positioned text for both levels. Use the span text to read the base alone. */
  readonly runs: readonly RubyRunRecord[];
}

interface MeasuredRun extends RubyTextRun {
  readonly width: number;
  readonly height: number;
  readonly baseline: number;
  readonly rotated: boolean;
}

function measured(
  runs: readonly RubyTextRun[],
  measurer: TextMeasurer,
  mode: 'line' | 'split' | 'column' = 'line'
) {
  const items: MeasuredRun[] = [];
  let width = 0,
    ascent = 0,
    descent = 0;
  function add(text: string, style: ResolvedRunStyle, rotated = false) {
    const advance = measureDisplayText(text, style, measurer);
    const metrics = measurer.lineMetrics(style, displayText(text, style));
    items.push({
      text,
      style,
      baseline: metrics.baseline,
      rotated,
      width: rotated ? metrics.height : advance,
      height: rotated ? advance : metrics.height,
    });
    ascent = Math.max(ascent, metrics.baseline);
    descent = Math.max(descent, metrics.height - metrics.baseline);
    width += advance;
  }
  for (const { text, style } of runs) {
    if (mode === 'column') {
      // Keep East Asian graphemes upright. Rotate each intervening string
      // as one run to preserve shaping and letter spacing.
      let from = 0;
      for (const range of eastAsiaRunsOfSegments([text])) {
        if (range.from > from) add(text.slice(from, range.from), style, true);
        for (const unit of segmentGraphemes(text.slice(range.from, range.to)))
          add(unit.text, style);
        from = range.to;
      }
      if (from < text.length) add(text.slice(from), style, true);
    } else if (mode === 'split') {
      for (const unit of segmentGraphemes(text)) add(unit.text, style);
    } else add(text, style);
  }
  return { items, width, ascent, descent };
}

/**
 * w:rubyBase (CT_RubyContent, ECMA-376 Part 1 §17.3.3.27) shares the line
 * baseline. w:rt (CT_RubyContent, §17.3.3.24) sits above it, or in a
 * vertical column to its right (w:rubyAlign, CT_RubyAlign, §17.3.3.26,
 * ST_RubyAlign §17.18.75).
 */
export function layoutRuby(input: RubyProjection, measurer: TextMeasurer): RubySpanRecord {
  const { alignment, raise } = input;
  const vertical = alignment === 'rightVertical';
  const distribute = alignment === 'distributeLetter' || alignment === 'distributeSpace';
  const base = measured(input.base, measurer);
  const guideText = input.guide.map((run) => run.text).join('');
  let guide = measured(input.guide, measurer, vertical ? 'column' : 'line');
  if (distribute && base.width > guide.width && guideText.length <= 256)
    guide = measured(input.guide, measurer, 'split');
  const runs: RubyRunRecord[] = [];
  const place = (run: MeasuredRun, level: RubyRunRecord['level'], x: number, y: number) => {
    const { text, style, baseline, width, height } = run;
    runs.push({
      text,
      style,
      level,
      baseline,
      ...(run.rotated ? { rotated: true as const } : {}),
      box: { x, y, width, height },
    });
  };
  let width = Math.max(base.width, guide.width);
  let baseline = Math.max(base.ascent, guide.items.length ? raise + guide.ascent : 0);
  let height = baseline + Math.max(base.descent, guide.descent - raise);
  if (vertical) {
    let column = 0,
      stack = 0;
    for (const run of guide.items) {
      column = Math.max(column, run.width);
      stack += run.height;
    }
    width = base.width + column;
    height = Math.max(stack, base.ascent + base.descent);
    baseline = (height - base.ascent - base.descent) / 2 + base.ascent;
    let y = (height - stack) / 2;
    for (const run of guide.items) {
      place(run, 'guide', base.width + (column - run.width) / 2, y);
      y += run.height;
    }
  } else {
    const extra = width - guide.width;
    const inset = alignment === 'distributeSpace' ? 0.5 : 0;
    const steps = guide.items.length - 1 + 2 * inset;
    const gap = distribute && steps > 0 && guideText.length <= 256 ? extra / steps : 0;
    let x = gap
      ? inset * gap
      : alignment === 'left'
        ? 0
        : alignment === 'right'
          ? extra
          : extra / 2;
    for (const run of guide.items) {
      place(run, 'guide', x, baseline - raise - run.baseline);
      x += run.width + gap;
    }
  }
  let x = vertical ? 0 : (width - base.width) / 2;
  for (const run of base.items) {
    place(run, 'base', x, baseline - run.baseline);
    x += run.width;
  }
  return { geometry: { box: { x: 0, y: 0, width, height }, baseline }, guideText, runs };
}
