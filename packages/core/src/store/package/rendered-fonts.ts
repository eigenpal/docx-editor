// Which font families the document's RENDERED text resolves to.
//
// A picker lists every declared face. A substitution notice needs only the faces
// behind rendered glyphs, so unused styles must not contribute to its answer.
//
// This derivation mirrors what layout will actually ask the measurer for. A run renders in
// ONE Latin family (`run-style.ts`: theme slot ?? `w:ascii` ?? `w:hAnsi`), resolved through
// the cascade layout applies: direct run `w:rFonts`, the `w:rStyle` chain, the `w:pStyle`
// chain, the enclosing table's `w:tblStyle` chain, then `w:docDefaults` — with the
// `w:default="1"` paragraph and table styles standing in where the reference is absent.
// The default character style contributes nothing, named or reached through `basedOn`
// (`style-cascade.ts` resolves the same way).
//
// Each glyph-bearing run resolves on its own, in the order layout applies: the run's own
// `w:rFonts`, its `w:rStyle` chain, its paragraph's `w:pStyle` chain, its table's
// `w:tblStyle` chain, then `w:docDefaults`. A family a nearer level overrides is not
// reported, and an East Asian family counts only for a run whose text has East Asian
// characters. The `w:hAnsi` family resolves the same way, on its own, and counts only for a
// run whose text has a non-ASCII character layout can draw in it. Documents often name an
// East Asian theme face and a heading face in styles that Latin body text never draws with,
// and a notice listing those faces warns about nothing.
//
// Deliberate bounds, all on the over-reporting side, never hiding a rendered face:
// - A used table style contributes its `w:tblStylePr` conditional-format families without
//   evaluating `w:tblLook` — a first-row face usually does render.
// - Only paragraphs, runs and tables that contain a GLYPH-BEARING run count — literal
//   `w:t`/`w:delText` text or a mark element the run's face paints (`w:footnoteRef`,
//   `w:tab`, …). An empty paragraph's mark metrics do move layout, but the notice's
//   contract is "text renders in the wrong face". A `w:sym` naming a face of its own is
//   the one mark that does NOT count, because layout paints it in that face instead of the
//   run's — see `GLYPH_MARKS` in `rendered-run-profiles.ts`. The broad export answer adds marks (`applyMark`).

import { composeFontSubtrees } from './subtree-memo-policy.ts';
import { defaultParagraphStyleIdOfElements } from './default-paragraph-style.ts';
import type { OoxmlElement, OoxmlNode } from './ooxml-tree.ts';
import { WML_NAMESPACE_URI } from './ooxml-shared.ts';
import {
  applyNode,
  createSummary,
  isStyledBlock,
  mergeSummary,
  walkSummary,
  type MutableSummary,
  type RenderedFontsSummary,
  type RunProfile,
} from './rendered-run-profiles.ts';
import type { DocumentThemeFonts } from './theme-font-scheme.ts';
import {
  eastAsiaFamilyFromRFonts,
  familyFromRFonts,
  hAnsiFamilyFromRFonts,
  validStyleId,
} from './run-defaults.ts';
import {
  FORMAT_DEFAULT_EAST_ASIAN_FAMILY,
  FORMAT_DEFAULT_LATIN_FAMILY,
} from './default-font-faces.ts';
import { weakRefOf, type WeakRefOf } from './weak-ref.ts';

export { MAX_SYMBOL_FONT_LENGTH } from './rendered-run-profiles.ts';

/** `basedOn` walk cap, matching `run-defaults`. */
const CHAIN_CAP = 16;
/**
 * Direct `w:style` children cap — the same bound as `MAX_STYLE_DEFINITIONS` in
 * `layout/style-cascade.ts` (kept by value: `binding` does not import the layout lane).
 */
const MAX_STYLE_DEFINITIONS = 4096;

function isElement(node: OoxmlNode): node is OoxmlElement {
  return node.kind !== 'textValue';
}

function childElement(parent: OoxmlElement, localName: string): OoxmlElement | undefined {
  for (const child of parent.children as readonly OoxmlNode[]) {
    if (isElement(child) && child.localName === localName) return child;
  }
  return undefined;
}

function attributeValue(node: OoxmlElement, localName: string): string | undefined {
  return node.attributes.find((attribute) => attribute.localName === localName)?.value;
}

/** `w:style/@w:default` — `ST_OnOff`, so `on` is legal alongside `1` and `true`. */
function isDefaultFlag(value: string | undefined): boolean {
  return value === '1' || value === 'true' || value === 'on';
}

function addFamily(families: Map<string, string>, family: string | null): void {
  // `familyFromRFonts` (and the style index built on it) already validated the name.
  if (family === null) return;
  const fold = family.toLowerCase();
  if (!families.has(fold)) families.set(fold, family);
}

interface SummaryMemo {
  readonly major: string | null;
  readonly minor: string | null;
  readonly majorEastAsia: string | null;
  readonly minorEastAsia: string | null;
  readonly majorBidi: string | null | undefined;
  readonly minorBidi: string | null | undefined;
  readonly summary: RenderedFontsSummary;
}
const summaryMemos = new WeakMap<OoxmlElement, SummaryMemo>();

/** Spread the w:rFonts (CT_Fonts, §17.3.2.26) scan over the opening's blocks and table rows. */
export function warmRenderedFontSubtrees(
  nodes: readonly OoxmlNode[],
  theme: DocumentThemeFonts,
  depth: number
): void {
  for (const node of nodes) if (isElement(node)) summaryOf(node, theme, depth);
}

function summaryOf(
  subtree: OoxmlElement,
  themeFonts: DocumentThemeFonts,
  depth: number
): RenderedFontsSummary {
  const cached = summaryMemos.get(subtree);
  if (
    cached &&
    cached.major === themeFonts.major &&
    cached.minor === themeFonts.minor &&
    cached.majorEastAsia === themeFonts.majorEastAsia &&
    cached.minorEastAsia === themeFonts.minorEastAsia &&
    cached.majorBidi === themeFonts.majorBidi &&
    cached.minorBidi === themeFonts.minorBidi
  ) {
    return cached.summary;
  }
  let summary: MutableSummary;
  if (composeFontSubtrees(subtree, depth)) {
    summary = composedSummary(subtree, themeFonts, depth);
  } else {
    summary = walkSummary(subtree, themeFonts);
  }
  summaryMemos.set(subtree, {
    major: themeFonts.major,
    minor: themeFonts.minor,
    majorEastAsia: themeFonts.majorEastAsia,
    minorEastAsia: themeFonts.minorEastAsia,
    majorBidi: themeFonts.majorBidi,
    minorBidi: themeFonts.minorBidi,
    summary,
  });
  return summary;
}

/** One wide container's composition, kept for its next revision; see {@link composedSummary}. */
interface Composition {
  /** Weakly: a kept composition must not keep a closed document's tree alive. */
  readonly children: WeakRefOf<readonly OoxmlNode[]>;
  readonly parts: readonly (RenderedFontsSummary | null)[];
  readonly summary: MutableSummary;
  readonly themeFonts: DocumentThemeFonts;
}
/** The last composition per container id: an edit makes a new container that keeps its id. */
const compositions = new Map<string, Composition>();
const MAX_COMPOSITIONS = 64;

function sameThemeFonts(a: DocumentThemeFonts, b: DocumentThemeFonts): boolean {
  return (
    a.major === b.major &&
    a.minor === b.minor &&
    a.majorEastAsia === b.majorEastAsia &&
    a.minorEastAsia === b.minorEastAsia &&
    a.majorBidi === b.majorBidi &&
    a.minorBidi === b.minorBidi
  );
}

/** Whether two summaries hold the same profiles: their keys name every profile field. */
function sameProfiles(a: RenderedFontsSummary | null, b: RenderedFontsSummary | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.profiles.size !== b.profiles.size) return false;
  for (const key of a.profiles.keys()) if (!b.profiles.has(key)) return false;
  return true;
}

/**
 * A wide container's summary from its children's. An edit rebuilds the path to what it
 * changed, so a body of thousands of blocks is new after every keystroke while all but one of
 * its children are the objects it had. Those keep their summaries without a memo lookup, and
 * when the changed ones hold the profiles they replace, the previous composition stands. Only a
 * container that adds nothing of its own (not a run, paragraph or table) reuses it.
 */
function composedSummary(
  subtree: OoxmlElement,
  themeFonts: DocumentThemeFonts,
  depth: number
): MutableSummary {
  const children = subtree.children as readonly OoxmlNode[];
  const neutral =
    subtree.namespaceUri !== WML_NAMESPACE_URI ||
    (subtree.localName !== 'r' && !isStyledBlock(subtree));
  const previous = neutral ? compositions.get(subtree.id) : undefined;
  const previousChildren = previous?.children.deref();
  const reusable =
    previous !== undefined &&
    previousChildren !== undefined &&
    previousChildren.length === children.length &&
    sameThemeFonts(previous.themeFonts, themeFonts);
  let unchanged = reusable;
  const parts = children.map((child, index) => {
    if (reusable && child === previousChildren[index]) return previous.parts[index]!;
    const part = isElement(child) ? summaryOf(child, themeFonts, depth + 1) : null;
    if (unchanged && !sameProfiles(part, previous!.parts[index]!)) unchanged = false;
    return part;
  });
  let summary: MutableSummary;
  if (unchanged) summary = previous!.summary;
  else {
    summary = createSummary();
    for (const part of parts) if (part) mergeSummary(summary, part);
    applyNode(subtree, summary, themeFonts);
  }
  if (neutral) {
    compositions.delete(subtree.id);
    compositions.set(subtree.id, { children: weakRefOf(children), parts, summary, themeFonts });
    if (compositions.size > MAX_COMPOSITIONS)
      compositions.delete(compositions.keys().next().value!);
  }
  return summary;
}

// ── Styles part index ────────────────────────────────────────────────────────────────────

interface StyleIndexEntry {
  readonly basedOn: string | null;
  readonly family: string | null;
  readonly eastAsiaFamily: string | null;
  readonly hAnsiFamily: string | null;
  readonly hint: string | null;
  /** Latin families named by `w:tblStylePr` conditional-format `w:rPr/w:rFonts`. */
  readonly conditionalFamilies: readonly string[];
  /** East Asian families named the same way. */
  readonly conditionalEastAsiaFamilies: readonly string[];
}

/** What one style reference resolves to along its `basedOn` chain. */
interface StyleChain {
  /** The nearest Latin family on the chain; deeper ones are overridden. */
  readonly latin: string | null;
  /** The nearest East Asian family on the chain. */
  readonly eastAsia: string | null;
  /** The nearest `w:hAnsi` family on the chain. */
  readonly hAnsi: string | null;
  /** The nearest `w:rFonts/@w:hint` on the chain. */
  readonly hint: string | null;
  /** Every conditional-format family on the chain (table styles only). */
  readonly conditional: readonly string[];
  readonly conditionalEastAsia: readonly string[];
}

const EMPTY_CHAIN: StyleChain = {
  latin: null,
  eastAsia: null,
  hAnsi: null,
  hint: null,
  conditional: [],
  conditionalEastAsia: [],
};

interface StyleIndex {
  readonly docDefaultLatin: string | null;
  readonly docDefaultEastAsia: string | null;
  readonly docDefaultHAnsi: string | null;
  readonly docDefaultHint: string | null;
  /** Whether the document defaults name a Latin face. */
  readonly docDefaultsNameLatin: boolean;
  /** The hAnsi face of a run that names a Latin face but no hAnsi face at any level. */
  readonly hAnsiSlotDefault: string | null;
  /** The East Asian face of East Asian text that no level names one for. */
  readonly fallbackEastAsia: string | null;
  readonly defaultParagraph: string | null;
  readonly defaultCharacter: string | null;
  readonly defaultTable: string | null;
  /** The chain a style reference resolves through. Cycle-safe, capped at {@link CHAIN_CAP}. */
  chain(styleId: string | null): StyleChain;
  /** A `w:rStyle` chain: {@link chain} without the default character style's own entry. */
  characterChain(styleId: string | null): StyleChain;
}

const EMPTY_STYLE_INDEX: StyleIndex = {
  docDefaultLatin: null,
  docDefaultEastAsia: null,
  docDefaultHAnsi: null,
  docDefaultHint: null,
  docDefaultsNameLatin: false,
  hAnsiSlotDefault: null,
  fallbackEastAsia: null,
  defaultParagraph: null,
  defaultCharacter: null,
  defaultTable: null,
  chain: () => EMPTY_CHAIN,
  characterChain: () => EMPTY_CHAIN,
};

interface StyleIndexMemo {
  readonly major: string | null;
  readonly minor: string | null;
  readonly majorEastAsia: string | null;
  readonly minorEastAsia: string | null;
  readonly majorBidi: string | null | undefined;
  readonly minorBidi: string | null | undefined;
  readonly index: StyleIndex;
}
const styleIndexMemos = new WeakMap<OoxmlElement, StyleIndexMemo>();

function rPrFamily(container: OoxmlElement, themeFonts: DocumentThemeFonts): string | null {
  const rPr = childElement(container, 'rPr');
  const rFonts = rPr ? childElement(rPr, 'rFonts') : undefined;
  return rFonts ? familyFromRFonts(rFonts, themeFonts) : null;
}

function rPrEastAsiaFamily(container: OoxmlElement, themeFonts: DocumentThemeFonts): string | null {
  const rPr = childElement(container, 'rPr');
  const rFonts = rPr ? childElement(rPr, 'rFonts') : undefined;
  return rFonts ? eastAsiaFamilyFromRFonts(rFonts, themeFonts) : null;
}

function rPrHint(container: OoxmlElement): string | null {
  const rPr = childElement(container, 'rPr');
  const rFonts = rPr ? childElement(rPr, 'rFonts') : undefined;
  return (rFonts && attributeValue(rFonts, 'hint')) ?? null;
}

function rPrHAnsiFamily(container: OoxmlElement, themeFonts: DocumentThemeFonts): string | null {
  const rPr = childElement(container, 'rPr');
  const rFonts = rPr ? childElement(rPr, 'rFonts') : undefined;
  return rFonts ? hAnsiFamilyFromRFonts(rFonts, themeFonts) : null;
}

function buildStyleIndex(stylesRoot: OoxmlElement, themeFonts: DocumentThemeFonts): StyleIndex {
  const entries = new Map<string, StyleIndexEntry>();
  let docDefaultFamily: string | null = null;
  let docDefaultEastAsiaFamily: string | null = null;
  let docDefaultHAnsiFamily: string | null = null;
  const styleElements: OoxmlElement[] = [];
  let defaultCharacter: string | null = null;
  let defaultTable: string | null = null;

  const docDefaults = childElement(stylesRoot, 'docDefaults');
  const rPrDefault = docDefaults ? childElement(docDefaults, 'rPrDefault') : undefined;
  if (rPrDefault) {
    docDefaultFamily = rPrFamily(rPrDefault, themeFonts);
    docDefaultEastAsiaFamily = rPrEastAsiaFamily(rPrDefault, themeFonts);
    docDefaultHAnsiFamily = rPrHAnsiFamily(rPrDefault, themeFonts);
  }

  const defaultRPr = rPrDefault ? childElement(rPrDefault, 'rPr') : undefined;
  const defaultRFonts = defaultRPr ? childElement(defaultRPr, 'rFonts') : undefined;
  const hasLatinReference =
    defaultRFonts &&
    ['ascii', 'hAnsi', 'asciiTheme', 'hAnsiTheme'].some((name) =>
      Boolean(attributeValue(defaultRFonts, name))
    );
  // A slot no level names: the format default under an authored rPrDefault, the body theme
  // face under the application profile. `resolveRunStyle` and the hAnsi pass agree.
  // A text that names no Latin face at any level keeps the body or surface default for both
  // Latin slots; one that names only an ascii face takes the slot default for hAnsi.
  const hAnsiSlotDefault = rPrDefault ? FORMAT_DEFAULT_LATIN_FAMILY : themeFonts.minor;
  if (!hasLatinReference) docDefaultFamily ??= hAnsiSlotDefault;
  const fallbackEastAsia = rPrDefault ? FORMAT_DEFAULT_EAST_ASIAN_FAMILY : themeFonts.minorEastAsia;

  let counted = 0;
  for (const child of stylesRoot.children as readonly OoxmlNode[]) {
    if (!isElement(child) || child.localName !== 'style') continue;
    if (counted >= MAX_STYLE_DEFINITIONS) break;
    counted += 1;
    const styleId = validStyleId(attributeValue(child, 'styleId'));
    if (styleId === null) continue;
    const basedOnElement = childElement(child, 'basedOn');
    const conditionalFamilies: string[] = [];
    const conditionalEastAsiaFamilies: string[] = [];
    for (const condition of child.children as readonly OoxmlNode[]) {
      if (!isElement(condition) || condition.localName !== 'tblStylePr') continue;
      const family = rPrFamily(condition, themeFonts);
      if (family !== null) conditionalFamilies.push(family);
      const eastAsiaFamily = rPrEastAsiaFamily(condition, themeFonts);
      if (eastAsiaFamily !== null) conditionalEastAsiaFamilies.push(eastAsiaFamily);
    }
    // Last duplicate wins; a later character or table duplicate without the flag CLEARS its
    // default; the default paragraph style follows the shared rule. All match
    // `buildStyleCascadeTable`, so the notice checks the definition layout paints from.
    entries.set(styleId, {
      basedOn: validStyleId(basedOnElement ? attributeValue(basedOnElement, 'val') : undefined),
      family: rPrFamily(child, themeFonts),
      eastAsiaFamily: rPrEastAsiaFamily(child, themeFonts),
      hAnsiFamily: rPrHAnsiFamily(child, themeFonts),
      hint: rPrHint(child),
      conditionalFamilies,
      conditionalEastAsiaFamilies,
    });
    const isDefault = isDefaultFlag(attributeValue(child, 'default'));
    const type = attributeValue(child, 'type');
    styleElements.push(child);
    if (type === 'character') {
      if (isDefault) defaultCharacter = styleId;
      else if (defaultCharacter === styleId) defaultCharacter = null;
    } else if (type === 'table') {
      if (isDefault) defaultTable = styleId;
      else if (defaultTable === styleId) defaultTable = null;
    }
  }
  const defaultParagraph = defaultParagraphStyleIdOfElements(styleElements);

  const chainMemo = new Map<string, StyleChain>();
  const characterChainMemo = new Map<string, StyleChain>();
  const walk = (
    styleId: string | null,
    memo: Map<string, StyleChain>,
    skip: string | null
  ): StyleChain => {
    if (styleId === null) return EMPTY_CHAIN;
    const cached = memo.get(styleId);
    if (cached) return cached;
    let latin: string | null = null;
    let eastAsia: string | null = null;
    let hAnsi: string | null = null;
    let hint: string | null = null;
    const conditional: string[] = [];
    const conditionalEastAsia: string[] = [];
    const seen = new Set<string>();
    let at: string | null = styleId;
    for (let hop = 0; at !== null && hop < CHAIN_CAP && !seen.has(at); hop += 1) {
      seen.add(at);
      const entry = entries.get(at);
      if (!entry) break;
      if (at === skip) {
        at = entry.basedOn;
        continue;
      }
      latin ??= entry.family;
      eastAsia ??= entry.eastAsiaFamily;
      hAnsi ??= entry.hAnsiFamily;
      hint ??= entry.hint;
      for (const family of entry.conditionalFamilies) conditional.push(family);
      for (const family of entry.conditionalEastAsiaFamilies) conditionalEastAsia.push(family);
      at = entry.basedOn;
    }
    const resolved = { latin, eastAsia, hAnsi, hint, conditional, conditionalEastAsia };
    memo.set(styleId, resolved);
    return resolved;
  };
  const chain = (styleId: string | null): StyleChain => walk(styleId, chainMemo, null);
  const characterChain = (styleId: string | null): StyleChain =>
    walk(styleId, characterChainMemo, defaultCharacter);

  return {
    docDefaultLatin: docDefaultFamily,
    docDefaultEastAsia: docDefaultEastAsiaFamily,
    docDefaultHAnsi: docDefaultHAnsiFamily,
    docDefaultHint: rPrDefault ? rPrHint(rPrDefault) : null,
    docDefaultsNameLatin: Boolean(hasLatinReference),
    hAnsiSlotDefault,
    fallbackEastAsia,
    defaultParagraph,
    defaultCharacter,
    defaultTable,
    chain,
    characterChain,
  };
}

function styleIndexOf(stylesRoot: OoxmlElement | null, themeFonts: DocumentThemeFonts): StyleIndex {
  if (!stylesRoot) {
    return {
      ...EMPTY_STYLE_INDEX,
      docDefaultLatin: themeFonts.minor,
      hAnsiSlotDefault: themeFonts.minor,
      fallbackEastAsia: themeFonts.minorEastAsia,
    };
  }
  const cached = styleIndexMemos.get(stylesRoot);
  if (
    cached &&
    cached.major === themeFonts.major &&
    cached.minor === themeFonts.minor &&
    cached.majorEastAsia === themeFonts.majorEastAsia &&
    cached.minorEastAsia === themeFonts.minorEastAsia &&
    cached.majorBidi === themeFonts.majorBidi &&
    cached.minorBidi === themeFonts.minorBidi
  ) {
    return cached.index;
  }
  const index = buildStyleIndex(stylesRoot, themeFonts);
  styleIndexMemos.set(stylesRoot, {
    major: themeFonts.major,
    minor: themeFonts.minor,
    majorEastAsia: themeFonts.majorEastAsia,
    minorEastAsia: themeFonts.minorEastAsia,
    majorBidi: themeFonts.majorBidi,
    minorBidi: themeFonts.minorBidi,
    index,
  });
  return index;
}

// ── Entry point ──────────────────────────────────────────────────────────────────────────

/**
 * The font families the document's rendered text resolves to, over the STORY roots (body,
 * headers/footers, notes — never the styles part itself): validated, deduplicated
 * case-insensitively (first-seen casing wins), sorted by code point. A document that
 * renders no character answers `[]`, whatever it declares.
 */
export interface RenderedFontFamilyCandidates {
  /** Families named directly by glyph-bearing runs, in story/read priority. */
  readonly direct: readonly string[];
  /** Families the style cascade resolves runs to, not already direct. */
  readonly inherited: readonly string[];
}

/**
 * The families the STYLES a profile references can name: every used chain's nearest Latin
 * and East Asian family, its conditional formats, and the document defaults, whether or not
 * a nearer level overrides them. The export lane loads fonts from this broader answer:
 * layout also measures paragraph marks, which take these faces even where no text does.
 */
function addBroadFamilies(
  profile: RunProfile,
  index: StyleIndex,
  inherited: Map<string, string>
): void {
  const chains = [
    index.characterChain(profile.runStyle ?? null),
    index.chain(profile.paragraphStyle ?? index.defaultParagraph),
    profile.tableStyle === false || profile.tableStyle === undefined
      ? EMPTY_CHAIN
      : index.chain(profile.tableStyle ?? index.defaultTable),
  ];
  // An empty mark is measured in its Latin face only (`shaped-measurer.ts` `lineMetrics`).
  const eastAsian = profile.mark !== true;
  for (const chain of chains) {
    if (eastAsian) addFamily(inherited, chain.eastAsia);
    addFamily(inherited, chain.latin);
    if (profile.hasHAnsi) addFamily(inherited, chain.hAnsi);
    for (const family of chain.conditional) addFamily(inherited, family);
    if (eastAsian) for (const family of chain.conditionalEastAsia) addFamily(inherited, family);
  }
  addFamily(inherited, index.docDefaultLatin);
  if (eastAsian) addFamily(inherited, index.docDefaultEastAsia);
  if (profile.hasHAnsi) addFamily(inherited, index.docDefaultHAnsi);
}

/** Whether any level of a run's cascade names a Latin face. */
function namesLatin(
  profile: RunProfile,
  chains: readonly StyleChain[],
  index: StyleIndex
): boolean {
  return (
    profile.latin !== null ||
    chains.some((chain) => chain.latin !== null) ||
    index.docDefaultsNameLatin
  );
}

/** The families one run profile renders in, nearest level first. */
function resolveProfile(
  profile: RunProfile,
  index: StyleIndex,
  direct: Map<string, string>,
  inherited: Map<string, string>
): void {
  const runChain = index.characterChain(profile.runStyle ?? null);
  const paragraphChain = index.chain(profile.paragraphStyle ?? index.defaultParagraph);
  const tableChain =
    profile.tableStyle === false || profile.tableStyle === undefined
      ? EMPTY_CHAIN
      : index.chain(profile.tableStyle ?? index.defaultTable);
  if (profile.latin !== null) addFamily(direct, profile.latin);
  else {
    addFamily(
      inherited,
      runChain.latin ?? paragraphChain.latin ?? tableChain.latin ?? index.docDefaultLatin
    );
  }
  // A table style's conditional formats (header row, banded rows) can override the run
  // face without `w:tblLook` being evaluated here: over-reported, never hidden.
  for (const family of tableChain.conditional) addFamily(inherited, family);
  // The `w:hAnsi` slot inherits on its own, so a nearer `w:ascii` does not hide it.
  if (profile.hasHAnsi) {
    if (profile.hAnsi !== null) addFamily(direct, profile.hAnsi);
    else {
      addFamily(
        inherited,
        runChain.hAnsi ??
          paragraphChain.hAnsi ??
          tableChain.hAnsi ??
          index.docDefaultHAnsi ??
          (namesLatin(profile, [runChain, paragraphChain, tableChain], index)
            ? index.hAnsiSlotDefault
            : null)
      );
    }
  }
  // Under a cascaded `w:hint="eastAsia"` hinted non-ASCII text draws in the East Asian face
  // too, as layout resolves it (`hasEastAsiaSymbolHint`). Over-reported for the conditional
  // ranges, never hidden.
  const hint =
    profile.hint ?? runChain.hint ?? paragraphChain.hint ?? tableChain.hint ?? index.docDefaultHint;
  if (!profile.hasEastAsian && !(profile.hasHAnsi && hint === 'eastAsia')) return;
  if (profile.eastAsia !== null) addFamily(direct, profile.eastAsia);
  else {
    addFamily(
      inherited,
      runChain.eastAsia ??
        paragraphChain.eastAsia ??
        tableChain.eastAsia ??
        index.docDefaultEastAsia ??
        index.fallbackEastAsia
    );
  }
  for (const family of tableChain.conditionalEastAsia) addFamily(inherited, family);
}

/**
 * Rendered-family candidates split into cap-safe direct and inherited priority tiers.
 *
 * The inherited tier is the BROAD answer ({@link addBroadFamilies}): font loading for export
 * must also cover the faces paragraph marks measure in.
 */
export function collectRenderedFontFamilyCandidates(
  storyRoots: readonly OoxmlElement[],
  stylesRoot: OoxmlElement | null,
  themeFonts: DocumentThemeFonts,
  /** Nodes whose glyphs are synthesized by layout rather than stored as literal text. @internal */
  projectedGlyphIds?: ReadonlySet<string>
): RenderedFontFamilyCandidates {
  return collectCandidates(storyRoots, stylesRoot, themeFonts, true, projectedGlyphIds);
}

function collectCandidates(
  storyRoots: readonly OoxmlElement[],
  stylesRoot: OoxmlElement | null,
  themeFonts: DocumentThemeFonts,
  broad: boolean,
  projectedGlyphIds?: ReadonlySet<string>
): RenderedFontFamilyCandidates {
  const index = styleIndexOf(stylesRoot, themeFonts);
  const directByFold = new Map<string, string>();
  const inheritedByFold = new Map<string, string>();
  for (const root of storyRoots) {
    const rootSummary = createSummary();
    // The root element is never a run or a styled block; its children carry the memo.
    for (const child of root.children as readonly OoxmlNode[]) {
      if (!isElement(child)) continue;
      mergeSummary(
        rootSummary,
        projectedGlyphIds && projectedGlyphIds.size > 0
          ? walkSummary(child, themeFonts, projectedGlyphIds)
          : summaryOf(child, themeFonts, 0)
      );
    }
    for (const profile of rootSummary.profiles.values()) {
      if (profile.mark && !broad) continue;
      // A run that reached the story root with no table around it is outside any table.
      const placed =
        profile.tableStyle === undefined ? { ...profile, tableStyle: false as const } : profile;
      resolveProfile(placed, index, directByFold, inheritedByFold);
      if (broad) addBroadFamilies(placed, index, inheritedByFold);
    }
  }

  for (const fold of directByFold.keys()) inheritedByFold.delete(fold);
  const inherited = [...inheritedByFold.values()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.freeze({
    direct: Object.freeze([...directByFold.values()]),
    inherited: Object.freeze(inherited),
  });
}

export function collectRenderedFontFamilies(
  storyRoots: readonly OoxmlElement[],
  stylesRoot: OoxmlElement | null,
  themeFonts: DocumentThemeFonts
): readonly string[] {
  // The PRECISE answer: only faces some rendered text actually resolves to.
  const candidates = collectCandidates(storyRoots, stylesRoot, themeFonts, false);
  const families = [...candidates.direct, ...candidates.inherited];
  families.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return families;
}
