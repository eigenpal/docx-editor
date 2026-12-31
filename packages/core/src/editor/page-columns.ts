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

/** One text column of one section on a page. The same column gives the same object. */
export interface PageColumn {
  readonly section: SectionProperties;
  readonly left: number;
  readonly width: number;
  /** The section has no other column. */
  readonly only: boolean;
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
  const pageNumber = page.pageFieldSource?.pageNumber ?? page.index + 1;
  const ofSection = new Map<SectionProperties, readonly PageColumn[]>();
  for (const [section, geometry] of geometries) {
    const { margin, width } = geometryOnPage(geometry, pageNumber);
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
        only: widths.length === 1,
      }))
    );
  }
  return {
    ofSection,
    // Indents (w:ind, CT_Ind, 17.3.1.12) move the edges of a paragraph, also past its column.
    // Without them, only a neighboring drawing narrows it, and its middle stays in the column.
    ofParagraph: paragraphs.map(({ box, indent }, index) =>
      nearestColumn(
        ofSection.get(sections[index]!)!,
        box.x + (box.width + indent.right - indent.left) / 2
      )
    ),
  };
}
