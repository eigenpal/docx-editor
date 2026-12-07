// Where each level of a list puts its marker and text, read the way layout paints it.
//
// Switching a list item between bullets and numbers mints a definition for the other kind.
// Its levels must sit where the item's old list put them, or the item jumps sideways.

import type {
  ListDefinitionGeometry,
  ListKind,
  ListLevelGeometry,
  OoxmlElement,
} from '@docx-editor.dev/core/store';
import { resolveNumberingLevel, type NumberingIndex } from '../layout/numbering-index.ts';
import { numberingLevelRank } from '../layout/numbering-level-tier.ts';
import { numberingParagraphProperties } from '../layout/numbering-paragraph-properties.ts';
import { cascadeParagraphFormatting, type StyleCascadeTable } from '../layout/style-cascade.ts';
import { styleChain } from '../layout/style-chain.ts';
import { readNumPr } from '../layout/list-paragraph-prelude.ts';
import { stockListAbstractId } from '../store/package/numbering-part.ts';
import type { CountedListItem, ListRestartDeps } from './surface-list-restart.ts';
import { listItemNumberSource, type ResolvedListItem } from '../layout/list-resolve.ts';
import { createListCounterState, expandCountersOf } from '../layout/list-counters.ts';
import { expandLvlText, type LevelNumberFormat } from '../layout/numbering-format.ts';
import type { ListMarkerFormat } from '../contracts/editor-queries.ts';

const LEVEL_COUNT = 9;

const twips = (points: number): number => Math.round(points * 20);

/** One signed first-line slot: a hanging indent wins, and a negative first line is one. */
function firstLineOffset(hanging: number, firstLine: number): ListLevelGeometry {
  return hanging > 0 || firstLine < 0
    ? { hanging: twips(hanging > 0 ? hanging : -firstLine) }
    : { firstLine: twips(firstLine) };
}

/**
 * The nine levels of `numId`, as the indent, suffix, marker alignment and level paragraph
 * properties they resolve to after `w:lvlOverride` and `w:numStyleLink`.
 *
 * Only what a level states is carried, so a level that leaves `w:hanging` to the style does
 * not gain one, and every item keeps the indent its level and its own formatting give it.
 * A level the list does not declare is left to the stock geometry. `index` must already
 * have its style links resolved, as layout's own index does.
 */
export function listDefinitionGeometry(
  index: NumberingIndex,
  numId: string
): ListDefinitionGeometry {
  return Array.from({ length: LEVEL_COUNT }, (_, ilvl): ListLevelGeometry | undefined => {
    const level = resolveNumberingLevel(index, numId, ilvl)?.level;
    if (!level) return undefined;
    const paragraphProperties = numberingParagraphProperties(level);
    const { indent } = level;
    const stated = indent.stated;
    return {
      ...(stated?.left ? { left: twips(indent.left) } : {}),
      ...(stated?.right ? { right: twips(indent.right) } : {}),
      ...(stated?.firstLineOffset ? firstLineOffset(indent.hanging, indent.firstLine) : {}),
      suffix: level.suff,
      align: level.lvlJc,
      ...(paragraphProperties ? { paragraphProperties } : {}),
    };
  });
}

/** Which sides of an indent a property list states: leading, trailing, first-line offset. */
export interface IndentSides {
  readonly left: boolean;
  readonly right: boolean;
  readonly offset: boolean;
}

/** The sides the `w:ind` entries in `properties` state. */
export function indentSidesOf(
  properties: readonly { localName: string; attributes?: Readonly<Record<string, string>> }[]
): IndentSides {
  const states = (...names: string[]) =>
    properties.some(
      (property) =>
        property.localName === 'ind' &&
        names.some((name) => property.attributes?.[name] !== undefined)
    );
  // A character-unit attribute states its side too: it overrides the twips one (§17.3.1.12).
  return {
    left: states('left', 'start', 'leftChars', 'startChars'),
    right: states('right', 'end', 'rightChars', 'endChars'),
    offset: states('hanging', 'firstLine', 'hangingChars', 'firstLineChars'),
  };
}

/**
 * The indent sides a paragraph's numbering STYLE states over its level, or null when the
 * paragraph names its list itself.
 *
 * A style that carries the `w:numPr` ranks itself (and the styles based on it) above the
 * level; a paragraph that names the list directly ranks the level above every style. The
 * switch writes `w:numPr` on the paragraph, so these sides lose to the level afterwards.
 */
export function styleNumberedIndentSides(
  table: StyleCascadeTable | undefined,
  paragraph: OoxmlElement
): IndentSides | null {
  if (!table) return null;
  const pPr = paragraph.children.find((child) => child.kind === 'paragraphProperties');
  const styleId = cascadeParagraphFormatting(table, pPr).styleId;
  const chain = styleId ? styleChain(table, styleId, 'paragraph') : [];
  const rank = numberingLevelRank(chain, pPr);
  if (rank >= chain.length) return null;
  return indentSidesOf(chain.slice(rank).flatMap((style) => style.paragraphProperties));
}

/**
 * Whether a paragraph style is a heading. The nearest style in its `basedOn` chain that states
 * `w:outlineLvl` decides, so a style based on Heading 1 that sets body text (level 9) is none;
 * a chain that states no level falls back to the heading names.
 */
export function isOutlineStyle(table: StyleCascadeTable | undefined, styleId: string): boolean {
  if (!table) return false;
  const chain = styleChain(table, styleId, 'paragraph');
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const style = chain[index]!;
    const stated = style.paragraphPropertiesNode?.children.find(
      (node) => node.kind !== 'textValue' && node.localName === 'outlineLvl'
    );
    if (stated) return style.outlineLevel !== null;
    if (style.outlineLevel !== null) return true;
  }
  return false;
}

/** The list and level a paragraph style numbers its paragraphs on, through its `basedOn` chain. */
export function styleNumberingOf(
  table: StyleCascadeTable | undefined,
  styleId: string
): { readonly numId: string; readonly ilvl: number } | null {
  if (!table) return null;
  const tiers = styleChain(table, styleId, 'paragraph').flatMap((style) =>
    style.paragraphPropertiesNode ? [style.paragraphPropertiesNode] : []
  );
  return readNumPr(tiers);
}

/**
 * The surface structure lane's list reads, over the numbering index layout resolves against
 * and the numbering part `numberingRoot` gives. Both are read per call, so a definition minted
 * since is seen.
 */
export function listDefinitionReads(
  index: () => NumberingIndex,
  numberingRoot: () => OoxmlElement | null
) {
  return {
    stockListAbstractOf: (kind: ListKind) => stockListAbstractId(numberingRoot(), kind),
    listGeometryOf: (numId: string) => listDefinitionGeometry(index(), numId),
    listLevelKindOf: (numId: string, level: number) => listLevelKind(index(), numId, level),
    listLevelStyleOf: (numId: string, level: number) =>
      resolveNumberingLevel(index(), numId, level)?.level.pStyle ?? null,
    listAbstractOf: (numId: string) => index().nums.get(numId)?.abstractNumId ?? null,
  };
}

/** Which kind of marker `numId` draws at `level`, or null when it does not resolve. */
export function listLevelKind(
  index: NumberingIndex,
  numId: string,
  level: number
): 'bullet' | 'ordered' | null {
  const resolved = resolveNumberingLevel(index, numId, level)?.level;
  if (!resolved) return null;
  return resolved.numFmt === 'bullet' ? 'bullet' : 'ordered';
}

/**
 * The deepest higher level whose item restarts `level`, per `w:lvlRestart` (CT_DecimalNumber,
 * §17.9.10), or null when no level does. Without the element, the level above restarts it. The
 * value 0, or a value that names this level or a deeper one, means it never restarts.
 */
function restartAfterLevel(level: number, lvlRestart: number | undefined): number | null {
  if (lvlRestart === undefined) return level > 0 ? level - 1 : null;
  if (lvlRestart === 0) return null;
  const trigger = lvlRestart - 1;
  return trigger < level ? trigger : null;
}

/** The format of a level that draws nothing, or no number of its own. */
const NO_NUMBER: ListMarkerFormat = { numFmt: 'none', markerPrefix: '', markerSuffix: '' };

/**
 * The marker text around the item's own number: `w:lvlText` (§17.9.11) expanded before and
 * after the item level's placeholder, with `values` for the other levels. A legal level
 * (`w:isLgl`, §17.9.4) draws every number in decimal, except `bullet` and `none`, which draw
 * no number. A level whose text has no placeholder for its own number, or more than one,
 * gives no format to preview.
 */
function markerFormatOf(
  index: NumberingIndex,
  numId: string,
  level: number,
  values: readonly number[]
): ListMarkerFormat {
  const own = resolveNumberingLevel(index, numId, level)?.level;
  const placeholder = `%${level + 1}`;
  const at = own ? own.lvlText.indexOf(placeholder) : -1;
  if (!own || own.vanish || at === -1 || own.lvlText.indexOf(placeholder, at + 2) !== -1) {
    return NO_NUMBER;
  }
  const legal = (format: LevelNumberFormat): LevelNumberFormat =>
    own.isLgl && format.numFmt !== 'bullet' && format.numFmt !== 'none'
      ? { numFmt: 'decimal' }
      : format;
  const formats: LevelNumberFormat[] = [];
  for (let ilvl = 0; ilvl <= 8; ilvl += 1) {
    formats.push(legal(resolveNumberingLevel(index, numId, ilvl)?.level ?? { numFmt: 'decimal' }));
  }
  return {
    numFmt: formats[level]!.numFmt,
    markerPrefix: expandLvlText(own.lvlText.slice(0, at), values, formats),
    markerSuffix: expandLvlText(own.lvlText.slice(at + 2), values, formats),
  };
}

/**
 * The list items a body layout counted, in story order, with the counters each one drew with.
 * Null without a count: the story is not the body, or nothing is numbered.
 */
export function countedListItemsOf(
  items: ReadonlyMap<string, ResolvedListItem> | undefined
): CountedListItem[] | null {
  if (!items) return null;
  const counted: CountedListItem[] = [];
  for (const [paragraphId, item] of items) {
    const source = listItemNumberSource(item);
    counted.push({
      paragraphId,
      numId: item.numId,
      level: item.ilvl,
      numFmt: item.numFmt,
      ...(item.ordinal !== undefined ? { ordinal: item.ordinal } : {}),
      ...(source ? { counters: source.expandCounters } : {}),
    });
  }
  return counted;
}

/**
 * The list reads that restart and continue take: the definition, start value, and restart
 * level of a level, how its marker draws the item's number, and whether it numbers headings through
 * an outline paragraph style.
 */
export function listRestartReads(
  linked: () => NumberingIndex,
  styles: () => StyleCascadeTable | undefined,
  numberingRoot: () => OoxmlElement | null
): Pick<ListRestartDeps, 'levelCount' | 'markerFormat' | 'markerFormatAfter' | 'headingLevel'> {
  return {
    levelCount: (numId, level) => {
      const resolved = resolveNumberingLevel(linked(), numId, level);
      if (!resolved) return null;
      // A replacing `w:lvl` states its own start, which wins over the `w:startOverride`.
      const override = linked().nums.get(numId)?.overrides.get(level);
      const start = override?.level?.start ?? resolved.startOverride ?? resolved.level.start;
      return {
        definition: resolved.abstractNumId,
        start,
        restartAfter: restartAfterLevel(level, resolved.level.lvlRestart),
      };
    },
    markerFormatAfter: (earlier, numId, level) => {
      const index = linked();
      // Count as layout counts: every earlier marker of the story, then the item.
      const counters = createListCounterState(index);
      for (const marker of earlier) counters.advance(marker.numId, marker.level);
      const advance = counters.advance(numId, level);
      return advance ? markerFormatOf(index, numId, level, expandCountersOf(advance)) : null;
    },
    markerFormat: (numId, level, values) => markerFormatOf(linked(), numId, level, values),
    headingLevel: (numId, level) => {
      const styleId = listDefinitionReads(linked, numberingRoot).listLevelStyleOf(numId, level);
      return styleId !== null && isOutlineStyle(styles(), styleId);
    },
  };
}
