import type { OoxmlElement, OoxmlNode } from '@docx-editor.dev/core/store';
import type { OoxmlProperty } from '../store/store/tree-op-types.ts';
import { inheritedNumberingProperties, numberingTier } from './numbering-level-tier.ts';
import { withNumberingTabRule } from './numbering-tab-rule.ts';
import { propertiesOf } from './paragraph-flow.ts';
import { paragraphMarkRunProperties } from './paragraph-mark-run.ts';
import { cascadedParagraphBorders, type ParagraphBorders } from './paragraph-style.ts';
import { cascadedTabStops, tabStopsFingerprint, type ResolvedTabStops } from './paragraph-tabs.ts';
import { applyLigatureCompatibility } from './run-ligatures.ts';
import { paragraphStyleChain, styleIdFromProps } from './style-chain.ts';
import { WML_NAMESPACE_URI } from '../store/package/ooxml-shared.ts';
import {
  findRunProperties,
  isElement,
  isValidStyleId,
  type StyleDefinition,
} from './style-definition-reader.ts';
import type {
  CascadedParagraphFormatting,
  StyleCascadeTable,
  TableCellStyleFormatting,
} from './style-cascade.ts';
import { legacyTableDefaultProperties } from './table-style-compatibility.ts';
import { combineStyleToggles } from './style-toggles.ts';

/**
 * What one paragraph style contributes to every body paragraph that names it.
 *
 * ECMA-376 Part 1 §17.7.2 (Style Hierarchy) applies the document defaults, then the paragraph
 * style, then direct formatting. Without a table style or a numbering level, the first two levels
 * depend only on the style id. So the cascade table can fold them once per style, and each
 * paragraph adds only its own `w:pPr` (`CT_PPr`, §17.3.1.26).
 *
 * Every array here is shared by each paragraph of the style. Callers must not mutate them.
 */
export interface ParagraphStyleBase {
  readonly chain: readonly StyleDefinition[];
  /** `docDefaults` paragraph properties, then each style of the chain, base first. */
  readonly inheritedParagraphProperties: readonly OoxmlProperty[];
  /** A numbering removal resets indents at the level where it occurs. */
  readonly inheritedForNumbering: (directPPr: OoxmlNode | undefined) => readonly OoxmlProperty[];
  /** `docDefaults` `w:pPr`, then each chain `w:pPr`, base first. */
  readonly paragraphPropertyNodes: readonly OoxmlNode[];
  /** Defaults and paragraph style levels combined. It carries the resolved toggle state. */
  readonly combinedRunProperties: readonly OoxmlProperty[];
  /** `combinedRunProperties` after the ligature compatibility rule. */
  readonly runProperties: readonly OoxmlProperty[];
  /** The paragraph mark's result of the same compatibility rule. */
  readonly markRunProperties: readonly OoxmlProperty[];
  /**
   * Tab stops after numbering's tab rule, and their fingerprint, folded over
   * `paragraphPropertyNodes`: the answer for a paragraph whose `w:pPr` has no `w:tabs`
   * (`CT_Tabs`, §17.3.1.38).
   */
  readonly tabs: () => { readonly stops: ResolvedTabStops; readonly token: string };
  /** Borders folded over `paragraphPropertyNodes`, for a `w:pPr` with no `w:pBdr` (CT_PBdr, §17.3.1.24). */
  readonly borders: () => ParagraphBorders;
}

/**
 * One memo per cascade table, keyed by the defined style id. It holds at most one entry per
 * style the table defines and one for the missing id, and it goes with the table.
 */
const bases = new WeakMap<StyleCascadeTable, Map<string | null, ParagraphStyleBase>>();

function lazy<T>(compute: () => T): () => T {
  let value: { readonly value: T } | undefined;
  return () => (value ??= { value: compute() }).value;
}

/** Shared style levels for a paragraph without a table style or numbering level. */
export function paragraphStyleBase(
  table: StyleCascadeTable,
  styleId: string | null
): ParagraphStyleBase {
  let byStyle = bases.get(table);
  if (!byStyle) {
    byStyle = new Map();
    bases.set(table, byStyle);
  }
  // Many w:pStyle values (CT_String, ECMA-376 Part 1 §17.3.1.27) can name
  // undefined styles. They all resolve the default chain. Only the caller
  // needs the requested ID when no default exists.
  const key = styleId !== null && table.styles.has(styleId) ? styleId : null;
  const known = byStyle.get(key);
  if (known) return known;
  const chain = paragraphStyleChain(table, key);
  const paragraphPropertyNodes: OoxmlNode[] = [];
  if (table.docDefaultsParagraphNode) paragraphPropertyNodes.push(table.docDefaultsParagraphNode);
  for (const style of chain) {
    if (style.paragraphPropertiesNode) paragraphPropertyNodes.push(style.paragraphPropertiesNode);
  }
  const combinedRunProperties = combineStyleToggles([
    { properties: table.docDefaultsRun, role: 'defaults', emit: true },
    { properties: [], role: 'xor', emit: true },
    { properties: chain.flatMap((style) => style.runProperties), role: 'xor', emit: true },
  ]);
  const inheritedParagraphProperties = [
    ...table.docDefaultsParagraph,
    ...chain.flatMap((style) => style.paragraphProperties),
  ];
  const base: ParagraphStyleBase = {
    chain,
    inheritedParagraphProperties,
    inheritedForNumbering: inheritedNumberingProperties(chain, inheritedParagraphProperties),
    paragraphPropertyNodes,
    combinedRunProperties,
    runProperties: applyLigatureCompatibility(
      combinedRunProperties,
      table.disableOptionalLigatures
    ),
    // paragraphMarkStyles uses identity to distinguish an unchanged mark.
    // As in the full cascade, only a compatibility override separates the
    // mark from the text. This affects w:vertAlign (CT_VerticalAlignRun,
    // ECMA-376 Part 1 §17.3.2.42) and the height of the line.
    markRunProperties: applyLigatureCompatibility(
      combinedRunProperties,
      table.disableOptionalLigatures
    ),
    tabs: lazy(() => {
      const stops = withNumberingTabRule(cascadedTabStops(paragraphPropertyNodes), table);
      return { stops, token: tabStopsFingerprint(stops) };
    }),
    borders: lazy(() => cascadedParagraphBorders(paragraphPropertyNodes)),
  };
  byStyle.set(key, base);
  return base;
}

// w:pStyle (CT_String, ECMA-376 Part 1 §17.3.1.27) names the same
// paragraph style for spacing, list membership and font discovery.
// Table formatting affects the inherited properties, never the style id.
export function paragraphStyleReference(table: StyleCascadeTable, pPr: OoxmlNode | undefined) {
  // As in propertiesOf and styleIdFromProps, the last qualified
  // property and attribute win, even when the last id is invalid.
  let value: string | undefined;
  if (pPr && isElement(pPr)) {
    for (const child of pPr.children) {
      if (
        !isElement(child) ||
        child.localName !== 'pStyle' ||
        child.namespaceUri !== WML_NAMESPACE_URI
      )
        continue;
      value = undefined;
      for (const attr of child.attributes)
        if (attr.localName === 'val' && attr.namespaceUri === WML_NAMESPACE_URI) value = attr.value;
    }
  }
  const requested = isValidStyleId(value) ? value : table.defaultParagraphStyleId;
  const base = paragraphStyleBase(table, requested);
  return { base, styleId: base.chain.at(-1)?.styleId ?? requested };
}

/** A body paragraph's cascade and the style levels it reuses. */
export interface BodyParagraphCascade {
  readonly cascaded: CascadedParagraphFormatting;
  readonly base: ParagraphStyleBase;
}

/** The style's tab stops when the paragraph's own `w:pPr` states no `w:tabs`. */
export function bodyTabStops(
  body: BodyParagraphCascade | null,
  pPr: OoxmlNode | undefined
): { readonly stops: ResolvedTabStops; readonly token: string } | undefined {
  return body && !statesChild(pPr, 'tabs') ? body.base.tabs() : undefined;
}

/** The style's borders when the paragraph's own `w:pPr` states no `w:pBdr`. */
export function bodyBorders(
  body: BodyParagraphCascade | null,
  pPr: OoxmlNode | undefined
): ParagraphBorders | undefined {
  return body && !statesChild(pPr, 'pBdr') ? body.base.borders() : undefined;
}

/** True when `pPr` states `localName` as a direct child, the only place a fold reads it. */
function statesChild(pPr: OoxmlNode | undefined, localName: string): boolean {
  if (!pPr || pPr.kind === 'textValue') return false;
  for (const child of pPr.children) {
    if (child.kind !== 'textValue' && child.localName === localName) return true;
  }
  return false;
}

/**
 * Reuse the paragraph style in body text and cells without a table style.
 * A resolved level needs the full cascade. A reset uses `w:numPr`
 * (CT_NumPr, ECMA-376 Part 1 §17.3.1.19) with `w:numId w:val="0"`
 * (CT_DecimalNumber, §17.9.18).
 */
export function cascadeBodyParagraph(
  table: StyleCascadeTable | undefined,
  directPPr: OoxmlNode | undefined,
  tableCellStyle?: TableCellStyleFormatting,
  numberingPPr?: OoxmlElement
): BodyParagraphCascade | null {
  if (!table || tableCellStyle || numberingPPr) return null;
  const directProps = propertiesOf(directPPr);
  const styleId = styleIdFromProps(directProps, 'pStyle') ?? table.defaultParagraphStyleId;
  const base = paragraphStyleBase(table, styleId);
  const inherited = base.inheritedForNumbering(directPPr);
  const markProps = propertiesOf(
    findRunProperties(directPPr && isElement(directPPr) ? directPPr : undefined)
  );
  const cascaded: CascadedParagraphFormatting = {
    paragraphProperties: directProps.length === 0 ? inherited : [...inherited, ...directProps],
    inheritedParagraphProperties: inherited,
    paragraphPropertyNodes: directPPr
      ? [...base.paragraphPropertyNodes, directPPr]
      : base.paragraphPropertyNodes,
    runProperties: base.runProperties,
    markRunProperties:
      markProps.length === 0
        ? base.markRunProperties
        : paragraphMarkRunProperties(table, base.combinedRunProperties, markProps, (props) =>
            applyLigatureCompatibility(props, table.disableOptionalLigatures)
          ),
    styleId: base.chain.at(-1)?.styleId ?? styleId ?? null,
  };
  return { cascaded, base };
}

/** Resolve all levels when table or numbering properties intervene. */
export function cascadeParagraphTiers(
  table: StyleCascadeTable,
  directPPr: OoxmlNode | undefined,
  tableCellStyle?: TableCellStyleFormatting,
  numberingPPr?: OoxmlElement
): CascadedParagraphFormatting {
  const directProps = propertiesOf(directPPr);
  const styleId = styleIdFromProps(directProps, 'pStyle') ?? table.defaultParagraphStyleId;
  const chain = paragraphStyleChain(table, styleId);
  // The level's `w:pPr` sits directly below the nearest `w:pPr` stating a `w:numPr`: above
  // the whole chain when that is the paragraph's own. List indents use the same rank
  // (`numberingLevelTiers`). A `w:numId w:val="0"` resets the indents below its `w:pPr`.
  const level = numberingTier(chain, directPPr, numberingPPr);
  const levelRank = level.rank;
  const styleProperties = (style: StyleDefinition, properties: readonly OoxmlProperty[]) =>
    tableCellStyle &&
    !table.strictTableStyleHierarchy &&
    style.styleId === table.defaultParagraphStyleId
      ? legacyTableDefaultProperties(
          properties,
          tableCellStyle.runProperties,
          tableCellStyle.statesTypography
        )
      : properties;

  const chainProperties = chain.map((style) => styleProperties(style, style.paragraphProperties));
  const inheritedParagraphProperties: OoxmlProperty[] = [
    ...table.docDefaultsParagraph,
    ...(tableCellStyle?.paragraphProperties ?? []),
    ...chainProperties.slice(0, levelRank).flat(),
    ...level.properties,
    ...chainProperties.slice(levelRank).flat(),
  ];
  const paragraphProperties: OoxmlProperty[] = [...inheritedParagraphProperties, ...directProps];

  const paragraphPropertyNodes: OoxmlNode[] = [];
  if (table.docDefaultsParagraphNode) paragraphPropertyNodes.push(table.docDefaultsParagraphNode);
  if (tableCellStyle)
    for (const node of tableCellStyle.paragraphPropertyNodes) paragraphPropertyNodes.push(node);
  chain.forEach((style, index) => {
    if (index === levelRank && numberingPPr) paragraphPropertyNodes.push(numberingPPr);
    if (style.paragraphPropertiesNode) paragraphPropertyNodes.push(style.paragraphPropertiesNode);
  });
  if (levelRank === chain.length && numberingPPr) paragraphPropertyNodes.push(numberingPPr);
  if (directPPr) paragraphPropertyNodes.push(directPPr);

  const directMarkRun = findRunProperties(
    directPPr && isElement(directPPr) ? directPPr : undefined
  );
  const markProps = propertiesOf(directMarkRun);

  // Content runs: defaults → table → paragraph style. Mark `w:pPr/w:rPr` is NOT content.
  //
  // THREE LEVELS, not one flat list. §17.7.3 combines a toggle property as
  // `val_table XOR val_paragraph XOR val_character` over the document defaults, and a whole
  // `basedOn` chain is ONE of those values. The character level joins in
  // `cascadeRunProperties`; what comes out here is the table and paragraph levels resolved
  // against the defaults, which is also the answer for a run that names no character style.
  const runProperties = combineStyleToggles([
    { properties: table.docDefaultsRun, role: 'defaults', emit: true },
    { properties: tableCellStyle?.runProperties ?? [], role: 'xor', emit: true },
    {
      properties: chain.flatMap((style) => styleProperties(style, style.runProperties)),
      role: 'xor',
      emit: true,
    },
  ]);
  // The paragraph MARK is the same cascade with the mark's own `w:pPr/w:rPr` on top: its
  // `w:rStyle` chain at the character level, then its direct properties, which are absolute.
  const markRunProperties = paragraphMarkRunProperties(table, runProperties, markProps, (props) =>
    applyLigatureCompatibility(props, table.disableOptionalLigatures)
  );

  return {
    paragraphProperties,
    inheritedParagraphProperties,
    paragraphPropertyNodes,
    runProperties: applyLigatureCompatibility(runProperties, table.disableOptionalLigatures),
    markRunProperties,
    // The style that applies: the default paragraph style when `w:pStyle` names no paragraph
    // style, so contextual spacing compares that paragraph as a default-style neighbour.
    styleId: chain.at(-1)?.styleId ?? styleId ?? null,
  };
}
