import { paragraphStyleReference, type ParagraphStyleBase } from './paragraph-style-base.ts';
// Per-paragraph list inputs for the story walk: the `w:numPr` a paragraph resolves to, its
// cascaded property tiers, and its outline level.

import type { OoxmlElement, OoxmlNode } from '@docx-editor.dev/core/store';
import type { OoxmlProperty } from '../store/store/tree-op-types.ts';
import type { ListItemLevel } from './list-item-level.ts';
import { numberingLevelTiers } from './numbering-level-tier.ts';
import { resolveParagraphOutlineLevel } from './paragraph-outline-level.ts';
import { propertiesOf } from './paragraph-flow.ts';
import { isBareSectionMark } from './section-mark-break.ts';
import { paragraphSectionNode } from './section-properties.ts';
import { cascadeParagraphFormatting, type StyleCascadeTable } from './style-cascade.ts';
import { styleSeparatorMembersOf } from './style-separator-group.ts';
import { styleIdFromProps } from './style-chain.ts';

function isElement(node: OoxmlNode): node is OoxmlElement {
  return node.kind !== 'textValue';
}

function attrVal(node: OoxmlElement, localName: string): string | undefined {
  for (let index = 0; index < node.attributes.length; index += 1) {
    const a = node.attributes[index]!;
    if (a.localName === localName) return a.value;
  }
  return undefined;
}

function childNamed(node: OoxmlElement, localName: string): OoxmlElement | undefined {
  for (let index = 0; index < node.children.length; index += 1) {
    const child = node.children[index]!;
    if (isElement(child) && child.localName === localName) return child;
  }
  return undefined;
}

/**
 * One `w:numPr` tier read per FIELD. `undefined` means the tier does not state the field.
 *
 * `numId: null` is a tier that states "no numbering": `w:val="0"` (§17.9.18 — the null
 * numbering definition), a `w:numId` with no value, or an oversized value (hostile-input
 * guard). `ilvl: null` is a stated level outside 0–8, which invalidates the tier's
 * numbering the same way; an unparseable level reads as 0, as before.
 */
export function numPrFieldsOf(
  node: OoxmlNode
): { numId: string | null | undefined; ilvl: number | null | undefined } | null {
  if (!isElement(node)) return null;
  const numPr = childNamed(node, 'numPr');
  if (!numPr) return null;
  const numIdNode = childNamed(numPr, 'numId');
  const ilvlNode = childNamed(numPr, 'ilvl');
  let numId: string | null | undefined;
  if (numIdNode) {
    const val = attrVal(numIdNode, 'val');
    numId = val !== undefined && val !== '0' && val.length <= 64 ? val : null;
  }
  let ilvl: number | null | undefined;
  if (ilvlNode) {
    const raw = attrVal(ilvlNode, 'val');
    const parsed = /^\d{1,2}$/.test(raw ?? '') ? Number(raw) : 0;
    ilvl = parsed <= 8 ? parsed : null;
  }
  return { numId, ilvl };
}

/**
 * Read `w:numPr` from cascaded paragraph-property nodes (lowest precedence first).
 *
 * Flat `OoxmlProperty[]` bags drop nested `ilvl`/`numId`, so this walks the tree nodes
 * the same way borders and tabs do.
 *
 * `w:ilvl` and `w:numId` inherit INDEPENDENTLY through the style chain and the direct
 * `w:pPr` (§17.3.1.19): a tier stating only the level keeps the id it inherits — the
 * standard Heading2–Heading9 shape, where only Heading1 names the `w:num` — and a tier
 * stating only the id keeps the inherited level. Treating each `w:numPr` node as a full
 * replacement dropped the id at every level-only tier and unnumbered the paragraph. A
 * stated `w:numId w:val="0"` (or an invalid value) still switches numbering off at that
 * tier even when a lower tier set one; a higher tier stating a valid id re-enables. A
 * level-only tier with no id inherited from below resolves to no numbering.
 */
export function readNumPr(
  paragraphPropertyNodes: readonly OoxmlNode[]
): { numId: string; ilvl: number } | null {
  let numId: string | null = null;
  let ilvl = 0;
  for (let index = 0; index < paragraphPropertyNodes.length; index += 1) {
    const node = paragraphPropertyNodes[index]!;
    const fields = numPrFieldsOf(node);
    if (!fields) continue;
    if (fields.numId !== undefined) numId = fields.numId;
    if (fields.ilvl !== undefined) {
      if (fields.ilvl === null) numId = null;
      else ilvl = fields.ilvl;
    }
  }
  return numId === null ? null : { numId, ilvl };
}

/**
 * Per-paragraph prelude for the story walk below, memoized on the paragraph NODE: which
 * `numPr` a paragraph resolves to — and the cascaded property tiers feeding its indent and
 * marker face — are pure functions of the immutable paragraph and the cascade table. An
 * edit republishes only the touched paragraphs, yet the resolver walks the WHOLE story per
 * keystroke; without this cache every unchanged paragraph re-ran the full style cascade
 * just to learn (usually) that it has no numbering. Only the counter advance is genuinely
 * sequential. `itemLevel` holds what the paragraph takes from its level. A paragraph counts on
 * one level, whose object keeps its identity because `resolveNumberingStyleLinks` reuses the
 * target's `levels` maps by reference; a numbering edit makes a new one, which replaces it.
 */
export interface ParagraphListPrelude {
  readonly styleCascade: StyleCascadeTable | undefined;
  /** Null for a paragraph without numbering, and for a numbered bare section mark. */
  readonly numPr: { readonly numId: string; readonly ilvl: number } | null;
  /**
   * The paragraph carries a section break and resolves a `w:numPr`. Its number then depends on
   * its content (see {@link paragraphListPrelude}), so a text edit can add or remove it.
   */
  readonly numberedSectionMark: boolean;
  /** Properties below and above the numbering level, from `numberingLevelTiers`. */
  readonly belowLevel: readonly OoxmlProperty[];
  readonly aboveLevel: readonly OoxmlProperty[];
  readonly inheritedMarkProps: readonly OoxmlProperty[];
  /** The paragraph's cascaded properties, which choose the marker's script lane (`w:bidi`). */
  readonly paragraphProperties: readonly OoxmlProperty[];
  /** Outline level 0-8 for a heading, null for body text. */
  readonly outlineLevel: number | null;
  /** What the paragraph last took from the level it counts on; see `listItemLevelOf`. */
  itemLevel?: ListItemLevel;
}
const paragraphListPreludes = new WeakMap<OoxmlElement, ParagraphListPrelude>();

// A body paragraph with no w:numPr (CT_NumPr, §17.3.1.19) or
// w:outlineLvl (CT_DecimalNumber, §17.3.1.20) can still inherit either.
// Cache only the answer for a defined style. An undefined style id can
// itself be a built-in heading, even when it shares the empty base.
const ordinaryStyles = new WeakMap<ParagraphStyleBase, boolean>();

export function listWalkPrelude(
  paragraph: OoxmlElement,
  styles: StyleCascadeTable | undefined
): ParagraphListPrelude | undefined {
  const cached = paragraphListPreludes.get(paragraph);
  if (cached && cached.styleCascade === styles) return cached;
  if (!styles) return paragraphListPrelude(paragraph, styles);
  const pPr = paragraph.children.find((child) => child.kind === 'paragraphProperties');
  if (pPr && isElement(pPr)) {
    for (let index = 0; index < pPr.children.length; index += 1) {
      const child = pPr.children[index]!;
      if (isElement(child) && (child.localName === 'numPr' || child.localName === 'outlineLvl'))
        return paragraphListPrelude(paragraph, styles);
    }
  }
  const { base, styleId } = paragraphStyleReference(styles, pPr);
  const defined = base.chain.length > 0;
  let ordinary = defined ? ordinaryStyles.get(base) : undefined;
  if (ordinary === undefined) {
    ordinary =
      !readNumPr(base.paragraphPropertyNodes) &&
      resolveParagraphOutlineLevel(base.inheritedParagraphProperties, styles, styleId) === null;
    if (defined) ordinaryStyles.set(base, ordinary);
  }
  return ordinary ? undefined : paragraphListPrelude(paragraph, styles);
}

export function paragraphListPrelude(
  paragraph: OoxmlElement,
  styleCascade: StyleCascadeTable | undefined
): ParagraphListPrelude {
  const cached = paragraphListPreludes.get(paragraph);
  if (cached && cached.styleCascade === styleCascade) return cached;
  const pPr = paragraph.children.find((child) => child.kind === 'paragraphProperties');
  const cascaded = styleCascade ? cascadeParagraphFormatting(styleCascade, pPr) : null;
  const nodes: readonly OoxmlNode[] = cascaded ? cascaded.paragraphPropertyNodes : pPr ? [pPr] : [];
  const directMarkRun = pPr && isElement(pPr) ? childNamed(pPr, 'rPr') : undefined;
  const resolvedNumPr = readNumPr(nodes);
  // A bare section mark is a paragraph whose mark carries the section break (`w:pPr/w:sectPr`,
  // `CT_SectPr`, ECMA-376 Part 1, 17.6.18) and that holds no content. It shows no list number,
  // and the count skips it, though its style or its own `w:numPr` numbers it (`CT_NumPr`,
  // Part 1, 17.3.1.19). The standard does not state this rule. Thesis templates put one, in
  // the numbered heading style, before each chapter. A numbered paragraph that holds content,
  // or that has no section break, keeps its number.
  const numberedSectionMark =
    resolvedNumPr !== null && paragraphSectionNode(paragraph) !== undefined;
  const numPr = numberedSectionMark && isBareSectionMark(paragraph) ? null : resolvedNumPr;
  // Only a list paragraph reads the tiers; skip the second style-chain walk for the rest.
  const tiers =
    numPr && styleCascade && cascaded
      ? numberingLevelTiers(styleCascade, cascaded.styleId, pPr)
      : { below: [], above: propertiesOf(pPr) };
  // The number takes the mark's formatting except its underline; only the level's own
  // `w:u` underlines it.
  const markProps = (cascaded ? cascaded.markRunProperties : propertiesOf(directMarkRun)).filter(
    (property) => property.localName !== 'u'
  );
  // An admitted separator hides its mark, not its heading number. Content and level
  // visibility remain independent, so an actually hidden list keeps its hidden marker.
  const inheritedMarkProps = styleSeparatorMembersOf(paragraph)
    ? [
        ...markProps.filter((property) => property.localName !== 'vanish'),
        ...(cascaded?.runProperties.filter((property) => property.localName === 'vanish') ?? []),
      ]
    : markProps;
  const paragraphProperties = cascaded ? cascaded.paragraphProperties : propertiesOf(pPr);
  const prelude: ParagraphListPrelude = {
    styleCascade,
    numPr,
    numberedSectionMark,
    belowLevel: tiers.below,
    aboveLevel: tiers.above,
    inheritedMarkProps,
    paragraphProperties,
    outlineLevel: resolveParagraphOutlineLevel(
      paragraphProperties,
      styleCascade,
      cascaded ? cascaded.styleId : styleIdFromProps(propertiesOf(pPr), 'pStyle')
    ),
  };
  paragraphListPreludes.set(paragraph, prelude);
  return prelude;
}
