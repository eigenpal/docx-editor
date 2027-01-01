// Read the two levels separately. Neither run list becomes editable story text.
import { type OoxmlElement, type OoxmlProperty } from '@docx-editor.dev/core/store';
import { rubyBaseRuns, rubyGuideRuns } from '../store/package/ruby-text.ts';
import {
  settingsAttributeValue as attr,
  settingsChildNamed as child,
} from '../store/package/settings-onoff.ts';
import { readHalfPointMeasure } from '../store/units.ts';
import { propertiesOfRunContainer, type RunPropertyCascader } from './field-run-text.ts';
import {
  fontSizeHalfPoints,
  resolveLayoutRunStyle,
  type ResolvedRunStyle,
  type ThemeFonts,
} from './run-style.ts';
import { eastAsiaRunsOfSegments, styleForFontSlot } from './script-itemization.ts';

export interface RubyTextRun {
  readonly text: string;
  readonly style: ResolvedRunStyle;
}

type Alignment =
  'center' | 'left' | 'right' | 'distributeLetter' | 'distributeSpace' | 'rightVertical';

export interface RubyProjection {
  readonly text: string;
  readonly base: readonly RubyTextRun[];
  readonly guide: readonly RubyTextRun[];
  readonly alignment: Alignment;
  readonly raise: number;
}

// w:rubyAlign (CT_RubyAlign, ECMA-376 Part 1 §17.3.3.26, ST_RubyAlign §17.18.75).
function alignmentOf(value?: string): Alignment {
  switch (value) {
    case 'left':
    case 'right':
    case 'distributeLetter':
    case 'distributeSpace':
    case 'rightVertical':
      return value;
    default:
      return 'center';
  }
}

function addRun(runs: RubyTextRun[], text: string, style: ResolvedRunStyle) {
  let start = 0;
  if (style.fontFamilyEastAsia && style.fontFamilyEastAsia !== style.fontFamily) {
    for (const range of eastAsiaRunsOfSegments([text])) {
      if (range.from > start) runs.push({ text: text.slice(start, range.from), style });
      runs.push({
        text: text.slice(range.from, range.to),
        style: styleForFontSlot(style, 'eastAsia'),
      });
      start = range.to;
    }
  }
  if (start < text.length) runs.push({ text: text.slice(start), style });
}

/** w:rubyPr (CT_RubyPr, §17.3.3.28) supplies sizes in half-points. */
export function projectRuby(
  node: OoxmlElement,
  props: readonly OoxmlProperty[],
  outer: ResolvedRunStyle,
  cascade: RunPropertyCascader | undefined,
  themeFonts?: ThemeFonts
): RubyProjection | undefined {
  const pr = child(node, 'rubyPr');
  const value = (key: string) => {
    const entry = pr && child(pr, key);
    return entry ? attr(entry, 'val') : undefined;
  };
  // w:hps always wins over a guide run. w:hpsBaseText only supplies a
  // missing w:sz on a base run (CT_HpsMeasure, §§17.3.3.10, 17.3.3.11,
  // 17.3.2.38 and ST_HpsMeasure §17.18.42).
  const alignment = alignmentOf(value('rubyAlign'));
  const baseSize = fontSizeHalfPoints(value('hpsBaseText'));
  const guideSize = fontSizeHalfPoints(value('hps'));
  // w:readModeInkLockDown/@w:fontSz (CT_ReadingModeInkLockDown,
  // §17.15.1.66) scales both levels. Inherited sizes already include it.
  const scale = themeFonts?.readingScale ?? 1;
  // w:lid (CT_Lang, §17.3.3.14) identifies the pronunciation language.
  // Use the ordinary w:lang parser to validate ST_Lang (§22.9.2.6).
  const lid = value('lid');
  const language: OoxmlProperty | undefined = lid
    ? { localName: 'lang', attributes: { val: lid, eastAsia: lid, bidi: lid } }
    : undefined;
  function level(guide: boolean): RubyTextRun[] {
    const runs: RubyTextRun[] = [];
    let length = 0;
    for (const run of guide ? rubyGuideRuns(node) : rubyBaseRuns(node)) {
      const direct = propertiesOfRunContainer(run.properties ?? undefined);
      const inherited = cascade ? cascade(props, direct) : [...props, ...direct];
      const style = resolveLayoutRunStyle(
        guide && language ? [...inherited, language] : inherited,
        themeFonts
      );
      if (style.hidden) continue;
      const directSize = fontSizeHalfPoints(
        direct.find((p) => p.localName === 'sz')?.attributes?.val
      );
      const authored = guide ? (guideSize ?? directSize) : (directSize ?? baseSize);
      const inheritedSize = guide ? outer.fontSizePt / 2 : style.fontSizePt;
      const size = authored === null ? inheritedSize : (authored / 2) * scale;
      const fontSizePt = Math.min(819 * scale, size);
      // Vertical guides can require one box per grapheme. Mixed scripts
      // can also split a single source run at every font change.
      length += run.text.length;
      if (guide && alignment === 'rightVertical' && length > 256) return [];
      addRun(runs, run.text, { ...style, fontSizePt });
      if (runs.length > 256) return [];
    }
    return runs;
  }
  const base = level(false);
  if (!base.length) return;
  // w:hpsRaise (CT_HpsMeasure, §17.3.3.12) is the lift in half-points.
  const raise = readHalfPointMeasure(value('hpsRaise'));
  return {
    text: base.map((run) => run.text).join(''),
    base,
    guide: level(true),
    raise: raise !== null && raise <= 32767 ? (raise / 2) * scale : base[0]!.style.fontSizePt,
    alignment,
  };
}
