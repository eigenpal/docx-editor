// The list marker of a paragraph inside a table cell takes the table style's run formatting.
import type { OoxmlElement, OoxmlProperty } from '@docx-editor.dev/core/store';
import { ordinalMarkerText, type FullContextNumberSource } from './list-counters.ts';
import { framedTokenJoin } from './layout-cache.ts';
import type { ResolvedListItem } from './list-resolve.ts';
import { markerMeasureToken } from './list-marker-measure-key.ts';
import { bulletMarkerStyle } from './marker-symbol-face.ts';
import { listMarkerRunStyle } from './list-marker-lane.ts';
import { markerComplexStyleFor, rememberMarkerComplexStyle } from './list-marker-complex-face.ts';
import {
  rememberViewNumber,
  viewNumberOf,
  viewNumberText,
  type ViewNumber,
  type ViewNumberSide,
} from './list-view-number-state.ts';
import { runStylesEqual } from './run-style.ts';
import {
  cascadeParagraphFormatting,
  cascadeRunProperties,
  type StyleCascadeTable,
  type TableCellStyleFormatting,
} from './style-cascade.ts';

interface MarkerSource {
  readonly number: FullContextNumberSource;
  /** The level's own `w:rPr` (17.9.6). */
  readonly level: readonly OoxmlProperty[];
  /** The marker text before symbol mapping, which picks a bullet's face. */
  readonly markerText: string;
}

/** What a resolved item's marker was built from; the item type is public, so a side channel. */
const markerSources = new WeakMap<ResolvedListItem, MarkerSource>();

/** Record the numbering level run properties and raw marker text of a resolved item. */
export function withListMarkerSource(item: ResolvedListItem, source: MarkerSource): void {
  markerSources.set(item, source);
}

/** Give `to`, an item derived from `from`, what `from`'s marker was built from. */
export function carryListMarkerSource(from: ResolvedListItem, to: ResolvedListItem): void {
  const source = markerSources.get(from);
  if (source) markerSources.set(to, source);
}

/** The same counter snapshot supplies the cell marker and any reference to its number. */
export function listItemNumberSource(item: ResolvedListItem): FullContextNumberSource | undefined {
  return markerSources.get(item)?.number;
}

const cellItems = new WeakMap<
  ResolvedListItem,
  WeakMap<TableCellStyleFormatting, ResolvedListItem>
>();

/**
 * The list item a cell paragraph's marker is measured and painted with.
 *
 * The marker takes the paragraph mark's run formatting, then the level's `w:rPr` (17.9.6).
 * In a table cell the mark's formatting includes the table style's run properties (17.7.6),
 * as the cell's text does, so a table style size or color reaches the marker. The level's
 * own properties and the paragraph style still win over the table style. Returns `item`
 * itself when the table style changes nothing, or for a picture marker.
 */
export function cellListItem(
  item: ResolvedListItem | undefined,
  paragraph: OoxmlElement,
  styleCascade: StyleCascadeTable | undefined,
  cellStyle: TableCellStyleFormatting | undefined
): ResolvedListItem | undefined {
  if (!item || !styleCascade || !cellStyle || item.picBullet) return item;
  if (cellStyle.runProperties.length === 0 && !cellStyle.statesTypography) return item;
  const source = markerSources.get(item);
  if (!source) return item;
  let byStyle = cellItems.get(item);
  const cached = byStyle?.get(cellStyle);
  if (cached) return cached;
  const pPr = paragraph.children.find((child) => child.kind === 'paragraphProperties');
  // The number takes the mark's formatting except its underline, as outside a table.
  const cascaded = cascadeParagraphFormatting(styleCascade, pPr, cellStyle);
  const mark = cascaded.markRunProperties.filter((property) => property.localName !== 'u');
  const resolved = {
    ...listMarkerRunStyle(
      cascadeRunProperties(mark, source.level, styleCascade),
      cascaded.paragraphProperties,
      styleCascade.themeFonts
    ),
    smallCaps: false,
  };
  const markerStyle =
    item.numFmt === 'bullet' ? bulletMarkerStyle(resolved, source.markerText) : resolved;
  if (runStylesEqual(markerStyle, item.markerStyle)) {
    if (!byStyle) cellItems.set(item, (byStyle = new WeakMap()));
    byStyle.set(cellStyle, item);
    return item;
  }
  const complex = markerComplexStyleFor(item.numFmt, markerStyle, cascaded.paragraphProperties);
  const language = markerStyle.languageLatin;
  const sameLanguage = language === item.markerStyle.languageLatin;
  // A number the revision views give says each of its view numbers in the cell's language.
  const view = viewNumberOf(item);
  const cellView = view && !sameLanguage ? localizedViewNumber(view, language) : view;
  const markerText = cellView
    ? viewNumberText(cellView)
    : sameLanguage
      ? item.markerText
      : (ordinalMarkerText(source.number, language) ?? item.markerText);
  const result = {
    ...item,
    markerStyle,
    markerText,
    cacheToken: framedTokenJoin([
      item.cacheToken,
      markerText,
      markerMeasureToken(markerStyle),
      complex ? markerMeasureToken(complex) : '',
    ]),
  };
  withListMarkerSource(result, source);
  if (cellView) rememberViewNumber(result, cellView);
  rememberMarkerComplexStyle(result, complex);
  if (!byStyle) cellItems.set(item, (byStyle = new WeakMap()));
  byStyle.set(cellStyle, result);
  return result;
}

/** `view` with each number it counted said in `language`, or `view` itself when none changes. */
function localizedViewNumber(view: ViewNumber, language: string | undefined): ViewNumber {
  const removed = localizedSide(view.removed, language);
  const added = localizedSide(view.added, language);
  return removed === view.removed && added === view.added
    ? view
    : {
        change: view.change,
        ...(removed ? { removed } : {}),
        ...(added ? { added } : {}),
      };
}

function localizedSide(
  side: ViewNumberSide | undefined,
  language: string | undefined
): ViewNumberSide | undefined {
  if (!side?.source || side.replaced) return side;
  const text = ordinalMarkerText(side.source, language);
  return text === null || text === side.text ? side : { ...side, text };
}
