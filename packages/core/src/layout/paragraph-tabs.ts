// OOXML paragraph tab stops for shared paragraph flow (body, cells, headers, footers).
//
// Positions are twips → points relative to the paragraph content origin (the left edge of
// the flow box / page content). Custom stops come from cascaded `w:pPr/w:tabs`; when no
// explicit stop lies past the cursor, a bounded default-tab interval advances as a left tab.
// Right/center/decimal stops size the tab glyph from the measured following segment so the
// segment's end/center/decimal lands on the stop — never a mere cursor jump.
//
// Hostile authored values are dropped or clamped; stop count is capped; nothing from the
// file is used as a loop bound or allocation size.

import { readTwipsMeasure, type OoxmlElement, type OoxmlNode } from '@docx-editor.dev/core/store';

/** Soft ceiling matching the practical custom-tab UI limit. */
export const MAX_TAB_STOPS = 64;

/**
 * Limit on the magnitude of a tab position (31_680 twips ≈ 22"), matching paragraph-spacing bounds so
 * a hostile stop cannot shove layout into pathological widths.
 */
export const MAX_TAB_POSITION_TWIPS = 31_680;

/** OOXML default when `w:settings/w:defaultTabStop` is absent: 720 twips = 0.5". */
export const DEFAULT_TAB_INTERVAL_TWIPS = 720;

/** The default tab interval in points — {@link DEFAULT_TAB_INTERVAL_TWIPS} converted. */
export const DEFAULT_TAB_INTERVAL_PT = DEFAULT_TAB_INTERVAL_TWIPS / 20;

/**
 * How a tab stop positions the text that follows it.
 *
 * Only `left` is a plain cursor jump. The other three size the tab glyph from the MEASURED
 * following segment, so its end, centre or decimal point lands on the stop.
 */
export type TabAlignment = 'left' | 'center' | 'right' | 'decimal';

/**
 * `w:tab/@w:leader` (ECMA-376 §17.3.1.38, ST_TabTlc): the character repeated across the
 * space a tab reserves. `none` is the default and is represented by an absent leader.
 *
 * This is the difference between a laid-out table of contents and a column of headings floating
 * next to a column of page numbers, so it is carried through layout to paint rather than
 * dropped as a geometry-irrelevant attribute.
 */
export type TabLeader = 'dot' | 'hyphen' | 'underscore' | 'heavy' | 'middleDot';

/**
 * The character each leader repeats (§17.3.1.38, ST_TabTlc).
 *
 * Lives with the type rather than with the painter because LAYOUT has to measure it: a
 * leader is the same character typed over and over, and the only way to space it the way
 * typing it would is to ask the measurer how wide it actually is.
 */
export const TAB_LEADER_GLYPH: ReadonlyMap<TabLeader, string> = new Map([
  ['dot', '.'],
  ['hyphen', '-'],
  ['underscore', '_'],
  ['heavy', '_'],
  ['middleDot', '\u00B7'],
]);

/**
 * The fields a `\t` span takes from the stop it reached: the stop's leader, with one leader
 * glyph measured by `measure` in the run's face, and the stop's alignment when it is not
 * `left`.
 */
export function tabStopSpanFields(
  destination: { readonly alignment: TabAlignment; readonly leader?: TabLeader },
  measure: (glyph: string) => number
): {
  readonly tabLeader?: TabLeader;
  readonly tabLeaderAdvancePt?: number;
  readonly tabAlignment?: Exclude<TabAlignment, 'left'>;
} {
  return {
    ...(destination.leader
      ? {
          tabLeader: destination.leader,
          tabLeaderAdvancePt: measure(TAB_LEADER_GLYPH.get(destination.leader) ?? '.'),
        }
      : {}),
    ...(destination.alignment !== 'left' ? { tabAlignment: destination.alignment } : {}),
  };
}

/** One authored `w:tab`: where it sits, how it aligns, and what fills the gap. */
export interface TabStop {
  /** Position from the paragraph content origin, in points. */
  readonly positionPt: number;
  readonly alignment: TabAlignment;
  /** Legacy `num` stop: positions a numbering suffix, not a tab in ordinary text. */
  readonly numberingOnly?: true;
  /**
   * Supplied at a hanging paragraph's text indent, not authored. It positions ordinary text
   * tabs only: the numbering suffix treats the indent by its own rule.
   */
  readonly implied?: true;
  /** Absent for `none` — the schema default and the overwhelming majority of stops. */
  readonly leader?: TabLeader;
}

/**
 * A paragraph's tab stops after the style cascade, with the default interval that applies past
 * the last explicit one.
 */
export interface ResolvedTabStops {
  /** Custom stops sorted by ascending position. */
  readonly stops: readonly TabStop[];
  /** Automatic tab interval in points. Zero leaves only the custom stops. */
  readonly defaultIntervalPt: number;
  /**
   * `w:doNotUseIndentAsNumberingTabStop` (§17.15.3): a numbering suffix tab goes to the
   * first authored stop past the marker, wherever it is, before it falls back to the indent.
   */
  readonly ignoreIndentAsNumberingTabStop?: true;
}

/** The frozen "no custom stops" value, so a paragraph without tabs mints no object. */
export const EMPTY_TAB_STOPS: ResolvedTabStops = Object.freeze({
  stops: Object.freeze([]),
  defaultIntervalPt: DEFAULT_TAB_INTERVAL_PT,
});

/**
 * `ST_TabJc` (§17.18.84) spellings this lane places, mapped to a physical alignment.
 *
 * `start`/`end` are the direction-relative names ISO 29500 Strict uses where Transitional
 * writes `left`/`right`, and a Strict-saved document writes nothing else. Dropping them
 * discarded the stop ENTIRELY — a right-aligned TOC stop became a default-interval left tab
 * and every page number in the table of contents slid inboard. `w:pPr/w:ind` and `w:jc`
 * already read the Strict spellings (`paragraph-style.ts`, `paragraph-flow.ts`); this makes
 * tabs agree with them. `num` is a legacy numbering-only stop; `bar` remains unhandled.
 *
 * This lane is left-to-right, so `start` is `left` and `end` is `right`, exactly as
 * `paragraphAlignment` resolves `w:jc`.
 */
const TAB_ALIGNMENTS = new Map<string, TabAlignment>([
  ['left', 'left'],
  ['start', 'left'],
  ['center', 'center'],
  ['right', 'right'],
  ['end', 'right'],
  ['decimal', 'decimal'],
]);

const TAB_LEADERS = new Set<string>(['dot', 'hyphen', 'underscore', 'heavy', 'middleDot']);

/** A resolved stop before ordering: position is the map key. */
interface TabStopEntry {
  readonly alignment: TabAlignment;
  readonly numberingOnly?: true;
  readonly leader?: TabLeader;
}

function isElement(node: OoxmlNode): node is OoxmlElement {
  return node.kind !== 'textValue';
}

function attributeValue(node: OoxmlElement, localName: string): string | undefined {
  return node.attributes.find((attribute) => attribute.localName === localName)?.value;
}

function childNamed(parent: OoxmlElement, localName: string): OoxmlElement | undefined {
  for (let index = 0; index < parent.children.length; index += 1) {
    const child = parent.children[index]!;
    if (isElement(child) && child.localName === localName) return child;
  }
  return undefined;
}

function integerTwips(raw: string | undefined): number | null {
  // Up to 9 integer digits so oversized values reach the clamp; longer strings are garbage.
  return readTwipsMeasure(raw);
}

function clampPositionTwips(twips: number): number | null {
  if (!Number.isFinite(twips)) return null;
  // w:tab (CT_TabStop, ECMA-376 Part 1, 17.3.1.37) has a signed
  // w:pos (ST_SignedTwipsMeasure, 17.18.81). A line that starts
  // in the margin can reach a stop there, including a list suffix
  // (w:suff, CT_LevelSuffix, 17.9.28). Bound both directions equally.
  return Math.max(-MAX_TAB_POSITION_TWIPS, Math.min(twips, MAX_TAB_POSITION_TWIPS));
}

/** One readable `w:tab` of a `w:tabs` element, in authored order. */
interface DeclaredStop {
  readonly twips: number;
  /** Absent for `clear`. */
  readonly entry?: TabStopEntry;
  /** Whether the order rules of {@link applyTabsElement} cover this `w:tab`. */
  readonly ordered: boolean;
}

/** The stops and clears of one `w:tabs`. Unknown `val` and non-stop kinds are ignored. */
function declaredStops(tabs: OoxmlElement): DeclaredStop[] {
  const declared: DeclaredStop[] = [];
  // Cap the walk — never `tabs.children.length` as a bound for allocation.
  let seen = 0;
  for (const child of tabs.children) {
    if (seen >= MAX_TAB_STOPS * 2) break;
    seen += 1;
    if (!isElement(child) || child.localName !== 'tab') continue;
    const authoredTwips = integerTwips(attributeValue(child, 'pos')) ?? NaN;
    const twips = clampPositionTwips(authoredTwips);
    if (twips === null) continue;
    const authoredVal = attributeValue(child, 'val');
    const val = authoredVal ?? 'left';
    const ordered =
      authoredVal !== undefined && val !== 'num' && twips > 0 && twips === authoredTwips;
    if (val === 'clear') {
      declared.push({ twips, ordered });
      continue;
    }
    const alignment = val === 'num' ? 'left' : TAB_ALIGNMENTS.get(val);
    if (alignment === undefined) continue;
    // An unrecognised leader is `none`, not a rejected stop: the geometry is still authored.
    const leader = attributeValue(child, 'leader');
    declared.push({
      twips,
      ordered,
      entry: {
        alignment,
        ...(val === 'num' ? { numberingOnly: true as const } : {}),
        ...(leader !== undefined && TAB_LEADERS.has(leader) ? { leader: leader as TabLeader } : {}),
      },
    });
  }
  return declared;
}

/**
 * The declared stops that repeat an inherited stop, with their positions. A repeat has the same
 * position, alignment, and leader.
 *
 * The comparison moves forward only. A stop before an earlier stop of the declaration cannot
 * repeat an inherited stop, and each inherited stop is repeated once.
 */
function repeatedStops(
  inherited: ReadonlyMap<number, TabStopEntry>,
  declared: readonly DeclaredStop[]
): Map<DeclaredStop, number> {
  const repeated = new Map<DeclaredStop, number>();
  let reachedTwips = 0;
  let consumedTwips = 0;
  for (const stop of declared) {
    const { twips, entry } = stop;
    if (!entry || !stop.ordered || twips < reachedTwips || twips === consumedTwips) continue;
    reachedTwips = twips;
    const same = inherited.get(twips);
    if (!same || same.numberingOnly) continue;
    if (same.alignment !== entry.alignment || same.leader !== entry.leader) continue;
    consumedTwips = twips;
    repeated.set(stop, twips);
  }
  return repeated;
}

/**
 * Apply one `w:tabs` element onto the position→stop map of the declarations before it, such
 * as those of the paragraph style (`w:style`, CT_Style, ECMA-376 Part 1 §17.7.4.17).
 *
 * `clear` removes an inherited stop at that position; recognised alignments upsert. At most
 * `MAX_TAB_STOPS` survive.
 *
 * The order of the stops in `w:tabs` (CT_Tabs, §17.3.1.38) counts in measured layouts,
 * although the standard does not state a rule:
 *
 * - A `w:tab` (CT_TabStop, §17.3.1.37) that repeats an inherited stop keeps that stop, also
 *   against a `clear` (ST_TabJc, §17.18.84) at its position. It does not count as an earlier
 *   stop. See {@link repeatedStops}.
 * - Any other stop at or before an earlier stop of the same element adds nothing. A skipped
 *   stop leaves an inherited stop at its position in place.
 * - A `clear` before an earlier `clear` of the same element removes nothing. A `clear` does
 *   not count as an earlier stop, and it does not remove a stop that this element added.
 *
 * The rules cover positive positions. A `num` stop, a clamped position, and a stop without
 * `w:val` do not take part in them.
 */
function applyTabsElement(
  byTwips: Map<number, TabStopEntry>,
  tabs: OoxmlElement | undefined
): void {
  if (!tabs) return;
  const declared = declaredStops(tabs);
  const repeated = repeatedStops(byTwips, declared);
  let lastAddedTwips = 0;
  let lastClearedTwips = 0;
  // A clear leaves both kinds of position alone. Only a repeat hides the clear from the order.
  const repeatedTwips = new Set(repeated.values());
  const added = new Set<number>();
  // Positions this element set outside the order rules.
  const unordered = new Set<number>();
  for (const stop of declared) {
    const { twips, entry, ordered } = stop;
    if (!entry) {
      if (repeatedTwips.has(twips)) continue;
      const late = ordered && twips < lastClearedTwips;
      if (ordered && !late) lastClearedTwips = twips;
      if (added.has(twips)) continue;
      if (late && !unordered.has(twips) && !byTwips.get(twips)?.numberingOnly) continue;
      byTwips.delete(twips);
      continue;
    }
    if (repeated.has(stop) && !unordered.has(twips)) continue;
    if (ordered && twips <= lastAddedTwips) continue;
    if (byTwips.size >= MAX_TAB_STOPS && !byTwips.has(twips)) continue;
    if (ordered) {
      lastAddedTwips = twips;
      added.add(twips);
    } else {
      unordered.add(twips);
      added.delete(twips);
      repeatedTwips.delete(twips);
    }
    byTwips.set(twips, entry);
  }
}

function mapToResolved(
  byTwips: Map<number, TabStopEntry>,
  defaultIntervalPt: number = DEFAULT_TAB_INTERVAL_PT
): ResolvedTabStops {
  const ordered = [...byTwips.entries()].sort((a, b) => a[0] - b[0]);
  const stops: TabStop[] = [];
  for (let index = 0; index < ordered.length && index < MAX_TAB_STOPS; index += 1) {
    const [twips, entry] = ordered[index]!;
    stops.push({ positionPt: twips / 20, ...entry });
  }
  return {
    stops: Object.freeze(stops),
    defaultIntervalPt,
  };
}

/**
 * Resolve tab stops from cascaded `w:pPr` nodes (docDefaults → style chain → direct).
 *
 * Each `w:tabs` merges with `clear` support; absence inherits. The leader travels with the
 * stop that declared it — a `clear` at the same position discards both together.
 */
export function cascadedTabStops(paragraphPropertyNodes: readonly OoxmlNode[]): ResolvedTabStops {
  const byTwips = new Map<number, TabStopEntry>();
  for (let index = 0; index < paragraphPropertyNodes.length; index += 1) {
    const node = paragraphPropertyNodes[index]!;
    if (!node || !isElement(node)) continue;
    applyTabsElement(byTwips, childNamed(node, 'tabs'));
  }
  return mapToResolved(byTwips);
}

/** Direct `w:pPr` only — used when no style cascade table is present. */
export function paragraphTabStops(pPr: OoxmlNode | undefined): ResolvedTabStops {
  if (!pPr || !isElement(pPr)) return EMPTY_TAB_STOPS;
  const byTwips = new Map<number, TabStopEntry>();
  applyTabsElement(byTwips, childNamed(pPr, 'tabs'));
  return mapToResolved(byTwips);
}

/**
 * Republish stops under a document-wide default-tab interval (`w:defaultTabStop`).
 *
 * The cascade resolves stops from the paragraph's own property chain, which cannot see
 * `settings.xml`; the interval is a document constant that arrives from the session. Returns
 * the input unchanged when nothing moves, so a cache-key fingerprint stays stable.
 */
export function withDefaultTabInterval(
  tabs: ResolvedTabStops,
  defaultIntervalPt: number | undefined
): ResolvedTabStops {
  if (defaultIntervalPt === undefined) return tabs;
  if (!Number.isFinite(defaultIntervalPt) || defaultIntervalPt < 0) return tabs;
  if (defaultIntervalPt === tabs.defaultIntervalPt) return tabs;
  return { ...tabs, defaultIntervalPt };
}

/**
 * Return a positive default tab interval in points for indentation commands.
 * When automatic stops are off, the command still needs a nonzero step.
 */
export function defaultTabIntervalFromSettings(settings: OoxmlNode | null | undefined): number {
  return automaticTabIntervalFromSettings(settings) || DEFAULT_TAB_INTERVAL_PT;
}

/**
 * ECMA-376 Part 1 §17.15.1.25, w:defaultTabStop (CT_TwipsMeasure,
 * ST_TwipsMeasure §22.9.2.14). Omission sets a 720-twip interval.
 * In measured layouts an explicit zero disables automatic stops.
 */
export function automaticTabIntervalFromSettings(settings: OoxmlNode | null | undefined): number {
  if (!settings || !isElement(settings)) return DEFAULT_TAB_INTERVAL_PT;
  const element = childNamed(settings, 'defaultTabStop');
  if (!element) return DEFAULT_TAB_INTERVAL_PT;
  const raw = attributeValue(element, 'val');
  const twips = integerTwips(raw);
  // A positive fraction that truncates to zero must keep the safe default.
  if (twips === 0 && raw !== undefined && !/[1-9-]/.test(raw)) return 0;
  if (twips === null || twips <= 0 || twips > MAX_TAB_POSITION_TWIPS) {
    return DEFAULT_TAB_INTERVAL_PT;
  }
  return twips / 20;
}

/** Where one tab character lands: the resolved x, and the stop that decided it. */
export interface TabDestination {
  readonly positionPt: number;
  readonly alignment: TabAlignment;
  /** Leader of the stop that was reached; absent for `none` and for default-interval tabs. */
  readonly leader?: TabLeader;
}

/**
 * How far a pen may sit short of a stop and still count as on it, in points.
 *
 * Pen positions are sums of measured advances from the line origin. When the first line
 * starts left of the margin, that sum can miss a stop by a rounding error (22.699999… for a
 * stop at 22.7). A pen that ends exactly on a stop after right-aligned text must not take
 * the same stop again as a zero-width destination.
 */
export const TAB_PEN_TOLERANCE_PT = 1e-6;

/** Whether a stop at `positionPt` lies past a pen at `currentX`, within the tolerance. */
export function tabStopPastPen(positionPt: number, currentX: number): boolean {
  return positionPt > currentX + TAB_PEN_TOLERANCE_PT;
}

/**
 * Next tab destination past `currentX`, preferring custom stops then the default interval.
 * A stop within {@link TAB_PEN_TOLERANCE_PT} of the pen counts as reached, not ahead.
 * Destination is clamped to `rightEdge` so stops cannot escape the content box.
 *
 * ECMA-376 Part 1 §17.3.3.32 (`tab`, Tab Character): "the tab character shall advance to
 * the next custom tab stop location which is further along than the starting location of
 * the tab", and "When there are no custom tab stops which are further than the current
 * position in the line, the tab character shall advance to the nearest multiple of the
 * defaultTabStop element (§17.15.1.25) width value."
 */
export function nextTabDestination(
  tabs: ResolvedTabStops,
  currentX: number,
  rightEdge: number,
  forNumbering = false
): TabDestination {
  const edge = Math.max(currentX, rightEdge);
  for (const stop of tabs.stops) {
    if (stop.numberingOnly && !forNumbering) continue;
    if (stop.implied && forNumbering) continue;
    if (tabStopPastPen(stop.positionPt, currentX)) {
      return {
        positionPt: Math.min(stop.positionPt, edge),
        alignment: stop.alignment,
        ...(stop.leader ? { leader: stop.leader } : {}),
      };
    }
  }
  // A w:tab (CT_Empty, §17.3.3.32) and a numbering w:suff (CT_LevelSuffix,
  // §17.9.28) both use custom stops first. Avoid division by a zero interval.
  if (tabs.defaultIntervalPt === 0) return { positionPt: currentX, alignment: 'left' };
  const interval = tabs.defaultIntervalPt > 0 ? tabs.defaultIntervalPt : DEFAULT_TAB_INTERVAL_PT;
  let next = Math.ceil((currentX + TAB_PEN_TOLERANCE_PT) / interval) * interval;
  if (!tabStopPastPen(next, currentX)) next += interval;
  // A default-interval tab has no leader: only an authored `w:tab` can carry one.
  return {
    positionPt: Math.min(next, edge),
    alignment: 'left',
  };
}

/**
 * Width of a tab glyph so the following segment lands on the destination.
 *
 * `segmentWidth` / `decimalOffset` are already measured in points. Decimal offset is the
 * advance from the segment start to the point a decimal stop aligns: the decimal character, the
 * end of a number before it, or the segment end (`measureFollowingTabSegment`).
 */
export function tabAdvanceWidth(
  alignment: TabAlignment,
  currentX: number,
  destinationX: number,
  segmentWidth: number,
  decimalOffset: number
): number {
  let target = destinationX;
  switch (alignment) {
    case 'center':
      target = destinationX - segmentWidth / 2;
      break;
    case 'right':
      target = destinationX - segmentWidth;
      break;
    case 'decimal':
      target = destinationX - decimalOffset;
      break;
    default:
      // left: following text starts at the stop
      target = destinationX;
  }
  const advance = target - currentX;
  return advance > 0 ? advance : 0;
}

/**
 * Stable fingerprint for layout cache keys — nested `w:tabs` are not in flat `OoxmlProperty`
 * bags, so style-inherited stops must be named explicitly or breaks would collide.
 */
export function tabStopsFingerprint(tabs: ResolvedTabStops): string {
  // The leader is in the key because the BREAK is what paint reads: a cached line reused
  // after a leader-only change would keep painting the old dots (or none).
  const stops = tabs.stops
    .map(
      (stop) =>
        `${stop.alignment}@${Math.round(stop.positionPt * 1000)}${stop.numberingOnly ? '#num' : ''}${stop.implied ? '#implied' : ''}${stop.leader ? `/${stop.leader}` : ''}`
    )
    .join(',');
  // The numbering rule moves a list's first line, so a break cached under the other rule
  // must not be reused.
  const rule = tabs.ignoreIndentAsNumberingTabStop ? '|numStop' : '';
  return `tabs(${stops}|d${Math.round(tabs.defaultIntervalPt * 1000)}${rule})`;
}
