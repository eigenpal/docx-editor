// The runs that `rendered-fonts.ts` reads faces from: which put a glyph on the page, and the
// font inputs of each. A document repeats a few inputs in all of its runs, so each distinct set
// is one shared profile.

import { isEastAsianCodePoint } from './east-asian-code-points.ts';
import type { OoxmlElement, OoxmlNode } from './ooxml-tree.ts';
import { WML_NAMESPACE_URI } from './ooxml-shared.ts';
import {
  eastAsiaFamilyFromRFonts,
  familyFromRFonts,
  hAnsiFamilyFromRFonts,
  validStyleId,
} from './run-defaults.ts';
import { runIsDirectlyHidden } from './run-hidden.ts';
import type { DocumentThemeFonts } from './theme-font-scheme.ts';

function isElement(node: OoxmlNode): node is OoxmlElement {
  return node.kind !== 'textValue';
}

function childElement(parent: OoxmlElement, localName: string): OoxmlElement | undefined {
  for (let index = 0; index < parent.children.length; index += 1) {
    const child: OoxmlNode = parent.children[index]!;
    if (isElement(child) && child.localName === localName) return child;
  }
  return undefined;
}

function attributeValue(node: OoxmlElement, localName: string): string | undefined {
  return node.attributes.find((attribute) => attribute.localName === localName)?.value;
}

/**
 * One glyph-bearing run's font inputs, with the paragraph and table context filled in on the
 * way up. `undefined` context is still open; `null` is a reference that is absent, so the
 * default style of the type stands in; `false` (tables only) is a run outside any table.
 */
export interface RunProfile {
  /** Every other field, as one string. */
  readonly key: string;
  /** The run's own Latin family from `w:rFonts`, or null when it names none. */
  readonly latin: string | null;
  /** The run's own East Asian family, or null. Read only when {@link hasEastAsian}. */
  readonly eastAsia: string | null;
  readonly hasEastAsian: boolean;
  /** The run's own `w:hAnsi` family, or null. Read only when {@link hasHAnsi}. */
  readonly hAnsi: string | null;
  /** Whether the run's text has a character layout can draw in the `w:hAnsi` face. */
  readonly hasHAnsi: boolean;
  /** The run's own `w:rFonts/@w:hint`, or null; styles and defaults can supply one too. */
  readonly hint: string | null;
  readonly runStyle: string | null;
  readonly paragraphStyle?: string | null;
  readonly tableStyle?: string | null | false;
  /** A paragraph mark (§17.3.1.29), not a run: only the broad answer counts it. */
  readonly mark?: true;
}

/** What one subtree's rendered text uses. Composes by union across sibling subtrees. */
export interface RenderedFontsSummary {
  /** Distinct run profiles, by {@link RunProfile.key}. */
  readonly profiles: ReadonlyMap<string, RunProfile>;
}

export interface MutableSummary {
  profiles: Map<string, RunProfile>;
}

export function createSummary(): MutableSummary {
  return { profiles: new Map() };
}

function profileOf(inputs: Omit<RunProfile, 'key'>): RunProfile {
  const key = JSON.stringify([
    inputs.latin,
    inputs.eastAsia,
    inputs.hasEastAsian,
    inputs.hAnsi,
    inputs.hasHAnsi,
    inputs.hint,
    inputs.runStyle,
    inputs.paragraphStyle === undefined ? 0 : inputs.paragraphStyle,
    inputs.tableStyle === undefined ? 0 : inputs.tableStyle,
    inputs.mark === true,
  ]);
  return { ...inputs, key };
}

function addProfile(into: MutableSummary, profile: RunProfile): void {
  if (!into.profiles.has(profile.key)) into.profiles.set(profile.key, profile);
}

export function mergeSummary(into: MutableSummary, from: RenderedFontsSummary): void {
  for (const profile of from.profiles.values()) addProfile(into, profile);
}

/** The attribute list of a run without a `w:rFonts`. */
const NO_FONTS: object = Object.freeze({});

/**
 * The profiles that documents share. A document without a theme part, and a run without a
 * `w:rFonts`, use objects that live as long as the page, so the entries are counted and all
 * are dropped at a limit. A dropped profile is made again with the same key.
 */
interface SharedProfiles {
  entries: number;
  /** Of runs and marks: per theme, `w:rFonts` attribute list, and other inputs. */
  readonly own: WeakMap<DocumentThemeFonts, WeakMap<object, Map<string, RunProfile>>>;
  /** Each open profile with its paragraph or table context filled in, by style id. */
  readonly inParagraph: WeakMap<RunProfile, Map<string | null, RunProfile>>;
  readonly inTable: WeakMap<RunProfile, Map<string | null, RunProfile>>;
}
const MAX_SHARED_PROFILES = 4096;
const noProfiles = (): SharedProfiles => ({
  entries: 0,
  own: new WeakMap(),
  inParagraph: new WeakMap(),
  inTable: new WeakMap(),
});
let shared = noProfiles();

/** @internal How many profiles documents share now, and the most they can. */
export function sharedProfileCountForTest(): { readonly now: number; readonly most: number } {
  return { now: shared.entries, most: MAX_SHARED_PROFILES };
}

function rememberProfile<K>(entries: Map<K, RunProfile>, key: K, profile: RunProfile): RunProfile {
  if (shared.entries >= MAX_SHARED_PROFILES) shared = noProfiles();
  else {
    shared.entries += 1;
    entries.set(key, profile);
  }
  return profile;
}

/** The entries of `key` in `map`, made on the first use. */
function entriesOf<K extends object, V extends object>(
  map: WeakMap<K, V>,
  key: K,
  create: () => V
): V {
  let entries = map.get(key);
  if (!entries) map.set(key, (entries = create()));
  return entries;
}

/** The profile of `fonts` and `inputs`, which name everything else `create` reads. */
function sharedProfile(
  theme: DocumentThemeFonts,
  fonts: OoxmlElement | undefined,
  inputs: string,
  create: () => Omit<RunProfile, 'key'>
): RunProfile {
  const byFonts = entriesOf(shared.own, theme, () => new WeakMap());
  const byInputs = entriesOf(byFonts, fonts?.attributes ?? NO_FONTS, () => new Map());
  return byInputs.get(inputs) ?? rememberProfile(byInputs, inputs, profileOf(create()));
}

function closedProfile(profile: RunProfile, isTable: boolean, styleId: string | null): RunProfile {
  if ((isTable ? profile.tableStyle : profile.paragraphStyle) !== undefined) return profile;
  const memo = isTable ? shared.inTable : shared.inParagraph;
  const byStyle = entriesOf(memo, profile, () => new Map());
  return (
    byStyle.get(styleId) ??
    rememberProfile(
      byStyle,
      styleId,
      profileOf(
        isTable ? { ...profile, tableStyle: styleId } : { ...profile, paragraphStyle: styleId }
      )
    )
  );
}

/** Fill the open paragraph or table context of every profile in `summary`. */
function closeContext(summary: MutableSummary, block: OoxmlElement): void {
  const isTable = block.localName === 'tbl';
  const properties = childElement(block, isTable ? 'tblPr' : 'pPr');
  const reference = properties
    ? childElement(properties, isTable ? 'tblStyle' : 'pStyle')
    : undefined;
  const styleId = validStyleId(reference ? attributeValue(reference, 'val') : undefined);
  const closed = new Map<string, RunProfile>();
  for (const profile of summary.profiles.values()) {
    const next = closedProfile(profile, isTable, styleId);
    closed.set(next.key, next);
  }
  summary.profiles = closed;
}

/**
 * Run children that paint a glyph in the RUN's face without carrying text: note reference
 * marks, tabs (leader dots measure in the run face) and hyphens. `w:br` paints nothing;
 * `w:instrText` is never painted — the field RESULT runs are.
 *
 * `w:sym` is NOT one of them when it names a face of its own. `layout/symbol-run.ts`
 * overrides the run's `rFonts` with `w:sym/@w:font`, so the run's own face draws nothing
 * there — and files often name that face on the run as well (a checkbox content control is
 * `w:rFonts ascii="MS Gothic"` beside `w:sym w:font="MS Gothic"`), which would put a
 * symbol face in this answer through the back door. It is ONE glyph whose code point
 * `layout/symbol-encoding.ts` resolves to a real Unicode character wherever it can, so the
 * fallback stack draws the character the author meant, and a notice naming the face would
 * report a fidelity loss the reader cannot see.
 *
 * A code point that table cannot map does paint as a tofu box without the authored face —
 * but the answer to that is supplying the face, not a notice. This module's contract is
 * text rendering in the wrong face, and the notice can only name families a font
 * configuration could cover. So the faces a resolver should TRY for a symbol are collected
 * separately (`collectSymbolFontFamilies`, and the export lane's own walk), and the editor
 * asks for them.
 *
 * A `w:sym` with no usable `@w:font` is the other case: nothing overrides the run, so the
 * glyph really does paint in the run's face, and the run counts like any other.
 */
const GLYPH_MARKS: ReadonlySet<string> = new Set([
  'tab',
  'noBreakHyphen',
  'softHyphen',
  'footnoteRef',
  'endnoteRef',
  'footnoteReference',
  'endnoteReference',
]);

/**
 * `layout/symbol-run.ts`'s `MAX_SYMBOL_FONT_LENGTH`, kept by value: the store lane does not
 * import layout, and this question is about what layout will DO, not what a name may be.
 *
 * Exported so a test can pin the two together. A silent drift would make a name in the gap
 * an override to one lane and not the other, and the run's real face would then be wrongly
 * kept in this answer or wrongly dropped from it, with nothing failing.
 */
export const MAX_SYMBOL_FONT_LENGTH = 128;

/**
 * Whether a `w:sym` replaces the run's face with one of its own.
 *
 * Answered by layout's rule, not this module's name validation. `symbolRunStyle` overrides
 * `rFonts` whenever `@w:font` is present and within its length bound — a vertical-writing
 * `@MS Gothic`, a name too long for a CSS sink, any of them. Asking `validFontFamily` here
 * instead would answer "no override" for a name layout does apply, and the run's own face
 * would enter this answer for a glyph that never paints in it.
 *
 * The attribute is read the way `symbol-run.ts` reads it — the WML namespace or none, since
 * unprefixed attributes on WML elements are common in authored packages — so a
 * foreign-namespaced `font`, which layout ignores, does not count as an override either.
 */
function symbolOverridesRunFace(sym: OoxmlElement): boolean {
  for (const attribute of sym.attributes) {
    if (attribute.localName !== 'font') continue;
    if (attribute.namespaceUri !== WML_NAMESPACE_URI && attribute.namespaceUri !== '') continue;
    return attribute.value.length > 0 && attribute.value.length <= MAX_SYMBOL_FONT_LENGTH;
  }
  return false;
}

/**
 * Whether a `w:r` puts a glyph on the page IN ITS OWN FACE: a non-empty `w:t`, a
 * `w:delText` (tracked deletions render in markup view — over-reporting in final view,
 * never hiding), a glyph mark element, or a `w:sym` that names no face of its own. A run
 * with direct `w:vanish` puts nothing on the page; one hidden through a style still counts,
 * and so does a run nested in a hidden run's text box (over-reported, never hidden).
 */
function runRendersGlyphs(run: OoxmlElement, projectedGlyphIds?: ReadonlySet<string>): boolean {
  if (runIsDirectlyHidden(run)) return false;
  if (projectedGlyphIds?.has(run.id)) return true;
  for (let index = 0; index < run.children.length; index += 1) {
    const child: OoxmlNode = run.children[index]!;
    if (!isElement(child) || child.namespaceUri !== WML_NAMESPACE_URI) continue;
    if (GLYPH_MARKS.has(child.localName)) return true;
    if (child.localName === 'sym') {
      if (!symbolOverridesRunFace(child)) return true;
      continue;
    }
    if (child.localName !== 't' && child.localName !== 'delText') continue;
    for (let at = 0; at < child.children.length; at += 1) {
      const grand: OoxmlNode = child.children[at]!;
      if (!isElement(grand) && grand.value.length > 0) return true;
    }
  }
  return false;
}

/**
 * Whether a code point can draw in the `w:hAnsi` face: a non-ASCII BMP character outside
 * the East Asian blocks above, Hebrew and Arabic. The no-break space counts, because it
 * advances in that face. Over-reports the hint-dependent ranges, never hides a drawn face.
 */
function isHAnsiCodePoint(codePoint: number): boolean {
  return (
    codePoint >= 0xa0 &&
    codePoint <= 0xffff &&
    !(codePoint >= 0x590 && codePoint <= 0x7bf) &&
    !(codePoint >= 0xfb1d && codePoint <= 0xfdff) &&
    !(codePoint >= 0xfe70 && codePoint <= 0xfefe) &&
    !isEastAsianCodePoint(codePoint)
  );
}

/** Which independently resolved slots the run's literal text reaches. */
function runTextSlots(run: OoxmlElement): { eastAsian: boolean; hAnsi: boolean } {
  let eastAsian = false;
  let hAnsi = false;
  for (let index = 0; index < run.children.length; index += 1) {
    const child: OoxmlNode = run.children[index]!;
    if (!isElement(child) || child.namespaceUri !== WML_NAMESPACE_URI) continue;
    if (child.localName !== 't' && child.localName !== 'delText') continue;
    for (let at = 0; at < child.children.length; at += 1) {
      const grand: OoxmlNode = child.children[at]!;
      if (isElement(grand)) continue;
      for (const character of grand.value) {
        const codePoint = character.codePointAt(0)!;
        if (codePoint < 0x80) continue;
        eastAsian ||= isEastAsianCodePoint(codePoint);
        hAnsi ||= isHAnsiCodePoint(codePoint);
        if (eastAsian && hAnsi) return { eastAsian, hAnsi };
      }
    }
  }
  return { eastAsian, hAnsi };
}

function applyRun(
  run: OoxmlElement,
  summary: MutableSummary,
  themeFonts: DocumentThemeFonts,
  projectedGlyphIds?: ReadonlySet<string>
): void {
  if (!runRendersGlyphs(run, projectedGlyphIds)) return;
  const rPr = childElement(run, 'rPr');
  const rFonts = rPr ? childElement(rPr, 'rFonts') : undefined;
  const { eastAsian, hAnsi } = runTextSlots(run);
  const rStyle = rPr ? childElement(rPr, 'rStyle') : undefined;
  const runStyle = validStyleId(rStyle ? attributeValue(rStyle, 'val') : undefined);
  const inputs = `${eastAsian ? 'e' : ''}${hAnsi ? 'h' : ''}:${runStyle ?? ''}`;
  addProfile(
    summary,
    sharedProfile(themeFonts, rFonts, inputs, () => ({
      latin: rFonts ? familyFromRFonts(rFonts, themeFonts) : null,
      // Hinted non-ASCII text can draw in the East Asian face too (see `resolveProfile`).
      eastAsia:
        rFonts && (eastAsian || hAnsi) ? eastAsiaFamilyFromRFonts(rFonts, themeFonts) : null,
      hasEastAsian: eastAsian,
      hint: (rFonts && attributeValue(rFonts, 'hint')) ?? null,
      hAnsi: rFonts && hAnsi ? hAnsiFamilyFromRFonts(rFonts, themeFonts) : null,
      hasHAnsi: hAnsi,
      runStyle,
    }))
  );
}

export function isStyledBlock(node: OoxmlElement): boolean {
  return (
    (node.localName === 'p' || node.localName === 'tbl') && node.namespaceUri === WML_NAMESPACE_URI
  );
}

/** A projected `w:fldSimple` result: one run in the paragraph's face, with no rPr. */
const PROJECTED_FIELD_PROFILE: RunProfile = profileOf({
  latin: null,
  eastAsia: null,
  hasEastAsian: false,
  hAnsi: null,
  hasHAnsi: false,
  hint: null,
  runStyle: null,
});

/** The node's own contribution, for a node whose descendants were already summarized. */
export function applyNode(
  node: OoxmlElement,
  summary: MutableSummary,
  themeFonts: DocumentThemeFonts,
  projectedGlyphIds?: ReadonlySet<string>
): void {
  if (node.namespaceUri !== WML_NAMESPACE_URI) return;
  if (projectedGlyphIds?.has(node.id) && node.localName === 'fldSimple') {
    addProfile(summary, PROJECTED_FIELD_PROFILE);
  }
  if (node.localName === 'r') applyRun(node, summary, themeFonts, projectedGlyphIds);
  else if (isStyledBlock(node)) {
    if (node.localName === 'p') applyMark(node, summary, themeFonts);
    closeContext(summary, node);
  }
}

/** The mark's `w:pPr/w:rPr` face. Its `w:rStyle` sizes only an empty line (layout). */
function applyMark(paragraph: OoxmlElement, summary: MutableSummary, theme: DocumentThemeFonts) {
  const pPr = childElement(paragraph, 'pPr');
  const rPr = pPr ? childElement(pPr, 'rPr') : undefined;
  const rFonts = rPr ? childElement(rPr, 'rFonts') : undefined;
  const rStyle = rPr ? childElement(rPr, 'rStyle') : undefined;
  let hasContent = false;
  for (const profile of summary.profiles.values()) {
    hasContent ||= profile.mark !== true && profile.paragraphStyle === undefined;
  }
  const runStyle = hasContent
    ? null
    : validStyleId(rStyle ? attributeValue(rStyle, 'val') : undefined);
  addProfile(
    summary,
    sharedProfile(theme, rFonts, `mark:${runStyle ?? ''}`, () => ({
      ...PROJECTED_FIELD_PROFILE,
      latin: rFonts ? familyFromRFonts(rFonts, theme) : null,
      runStyle,
      mark: true,
    }))
  );
}

/** Elements that {@link applyNode} reads. */
const OWN_CONTRIBUTION: ReadonlySet<string> = new Set(['r', 'p', 'tbl', 'fldSimple']);

/** Whether `node` or anything under it can add a profile. Properties and text cannot. */
function mayAddProfiles(node: OoxmlNode): node is OoxmlElement {
  if (!isElement(node) || node.kind === 'runProperties' || node.kind === 'paragraphProperties')
    return false;
  return OWN_CONTRIBUTION.has(node.localName) || node.children.some(isElement);
}

/**
 * Summarize `subtree` without the memo: a post-order walk on an explicit stack, so a deep
 * generic subtree cannot overflow the call stack. Each paragraph or table closes the context
 * of exactly the profiles found beneath it.
 */
export function walkSummary(
  subtree: OoxmlElement,
  themeFonts: DocumentThemeFonts,
  projectedGlyphIds?: ReadonlySet<string>
): MutableSummary {
  const frames: { node: OoxmlElement; summary: MutableSummary; next: number }[] = [
    { node: subtree, summary: createSummary(), next: 0 },
  ];
  for (;;) {
    const frame = frames[frames.length - 1]!;
    const children = frame.node.children as readonly OoxmlNode[];
    if (frame.next < children.length) {
      const child = children[frame.next]!;
      frame.next += 1;
      if (!mayAddProfiles(child)) continue;
      // A run of plain text closes no context, so its profile goes straight to its parent.
      if (child.localName === 'r' && !child.children.some(mayAddProfiles))
        applyNode(child, frame.summary, themeFonts, projectedGlyphIds);
      else frames.push({ node: child, summary: createSummary(), next: 0 });
      continue;
    }
    applyNode(frame.node, frame.summary, themeFonts, projectedGlyphIds);
    frames.pop();
    const parent = frames[frames.length - 1];
    if (!parent) return frame.summary;
    mergeSummary(parent.summary, frame.summary);
  }
}
