// The text column each paragraph of a page flows in, in the page's content coordinates.
//
// `w:cols` (CT_Columns, ECMA-376 Part 1, 17.6.4) splits a section into columns, and a
// continuous section can share a page with a section that has other columns or margins. So one
// height on a page can hold several paragraphs, and only the column tells them apart.

import { geometryOfSection, pageMarginSettingsFrom } from '../layout/index.ts';
import { geometryOnPage } from '../layout/page-geometry.ts';
import { sectionMarginSettings } from '../layout/page-margin-settings.ts';
import { resolveSectionColumns } from '../layout/section-columns.ts';
import type { SectionProperties } from '../layout/section-properties.ts';
import type { PageRecord, ParagraphFragmentRecord } from '../layout/semantic-records.ts';
import { settingsOnOff } from '../store/package/settings-onoff.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';

/** Margins that differ by less than this, in points, are the same margin. */
const SAME_EDGE_PT = 0.01;

/** One text column of one section on a page. The same column gives the same object. */
export interface PageColumn {
  readonly section: SectionProperties;
  readonly left: number;
  readonly width: number;
  /** The section's own text area on this page: its left and right margin edges. */
  readonly marginLeft: number;
  readonly marginRight: number;
}

/** The column that holds `x`, or the closest one when `x` is between or beside the columns. */
export function nearestColumn(columns: readonly PageColumn[], x: number): PageColumn {
  const distance = ({ left, width }: PageColumn) => Math.max(0, left - x, x - (left + width));
  return columns.reduce((best, column) => (distance(column) < distance(best) ? column : best));
}

/** Every column of the sections on a page, and the column of each paragraph asked about. */
export interface PageColumns {
  readonly ofSection: ReadonlyMap<SectionProperties, readonly PageColumn[]>;
  /** One column per paragraph, in the order the paragraphs were given. */
  readonly ofParagraph: readonly PageColumn[];
}

/** The section columns that `paragraphs`, all of them on `page`, flow in. */
export function pageColumnsOf(
  surface: PaginatedSurface,
  page: PageRecord,
  paragraphs: readonly ParagraphFragmentRecord[]
): PageColumns {
  const settings = surface.session.settingsRoot();
  const marginSettings = sectionMarginSettings(
    pageMarginSettingsFrom(settings),
    settings ? settingsOnOff(settings, 'evenAndOddHeaders') : false
  );
  const sections = paragraphs.map((p) => surface.sectionPropertiesAt(p.paragraphId));
  const geometries = new Map(
    [...new Set(sections)].map((section) => [section, geometryOfSection(section, marginSettings)])
  );
  const pageLeft = page.contentBox.x - page.box.x;
  // A page record does not publish its displayed number. Its content box shows which side
  // margins it uses: an even page matches only the even margins of the section that opened it.
  const isAtPageLeft = (left: number) => Math.abs(left - pageLeft) <= SAME_EDGE_PT;
  const isEven =
    ![...geometries.values()].some(({ margin }) => isAtPageLeft(margin.left)) &&
    [...geometries.values()].some(
      ({ evenPageMargin }) => evenPageMargin !== undefined && isAtPageLeft(evenPageMargin.left)
    );
  const ofSection = new Map<SectionProperties, readonly PageColumn[]>();
  for (const [section, geometry] of geometries) {
    const { margin, width } = geometryOnPage(geometry, isEven ? 2 : 1);
    // A continuous section keeps its own left margin on the page it shares.
    const marginLeft = margin.left - pageLeft;
    const contentWidth = width - margin.left - margin.right;
    const { widths, lefts } = resolveSectionColumns(section.columns, contentWidth);
    ofSection.set(
      section,
      widths.map((columnWidth, index) => ({
        section,
        left: marginLeft + lefts[index]!,
        width: columnWidth,
        marginLeft,
        marginRight: marginLeft + contentWidth,
      }))
    );
  }
  return {
    ofSection,
    // Indents and a neighboring drawing move a paragraph inside its column, so its middle is
    // the part that stays in the column.
    ofParagraph: paragraphs.map(({ box }, index) =>
      nearestColumn(ofSection.get(sections[index]!)!, box.x + box.width / 2)
    ),
  };
}
