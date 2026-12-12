// Page-anchored floating tables at the start of a continuous section.
//
// A continuous section break (`w:type`, ECMA-376 Part 1 §17.6.22, ST_SectionMark §17.18.77) keeps
// the next section on the sheet where the last one ended. A floating table (`w:tblpPr`,
// CT_TblPPr, §17.4.57) whose vertical anchor is the page or the margin takes its place on that
// sheet, not in the flow. So the earlier section's text on that sheet wraps around it too. When
// that text then no longer fits, the table moves to the next sheet with its anchor, and the
// earlier text stays where it was.
//
// The earlier section lays such leading tables out after its own section mark: it places them on
// its last sheet and wraps its text around them. The continued section then flows around them
// as floats an earlier section left on the sheet (`continued-page-zones.ts`).
import type { OoxmlElement } from '@docx-editor.dev/core/store';
import type { DocumentSection } from './section-properties.ts';
import type {
  BlockFragmentRecord,
  LayoutBox,
  PageGeometry,
  PageRecord,
} from './semantic-records.ts';
import type { PageContentInsets } from './page-furniture-insets.ts';
import { tablePropertiesOf } from './cell-float-tables.ts';
import { readTableFloatPosition } from './table-float-properties.ts';

/**
 * Whether two sections could occupy one sheet: identical page box (size / orientation).
 *
 * A sheet has ONE size. Layout honours `continuous` by continuing the column on the current
 * page; a continuous break that also changes paper size or orientation starts a new page.
 * Mid-page margin / header-distance changes stay on the sheet: the continued section takes
 * its own side margins below the resumed cursor (`continued-section-origin.ts`), and the host
 * sheet keeps its furniture.
 */
export function samePageSize(a: PageGeometry, b: PageGeometry): boolean {
  return a.width === b.width && a.height === b.height;
}

function pageAnchoredFloat(block: OoxmlElement | undefined): boolean {
  if (block?.kind !== 'table') return false;
  const position = readTableFloatPosition(tablePropertiesOf(block));
  return position !== undefined && position.vertAnchor !== 'text';
}

/**
 * For each section, how many leading blocks of the NEXT section it lays out after its mark.
 *
 * Only page-anchored floating tables move, and only into a single-column section on a sheet of
 * the same size and side margins, so the tables keep the horizontal position their own section
 * gives them.
 */
export function hostedLeadingFloats(
  blocks: readonly OoxmlElement[],
  sections: readonly DocumentSection[],
  geometries: readonly PageGeometry[]
): readonly number[] {
  return sections.map((section, index) => {
    const next = sections[index + 1];
    const here = geometries[index]!;
    const there = geometries[index + 1];
    if (
      !next ||
      !there ||
      next.properties.breakType !== 'continuous' ||
      section.blockEndExclusive <= section.blockStart ||
      section.properties.columns.count > 1 ||
      next.properties.columns.count > 1 ||
      !samePageSize(here, there) ||
      here.margin.left !== there.margin.left ||
      here.margin.right !== there.margin.right
    )
      return 0;
    let count = 0;
    while (
      next.blockStart + count < next.blockEndExclusive &&
      pageAnchoredFloat(blocks[next.blockStart + count])
    )
      count += 1;
    return count;
  });
}

/** One sheet's content box, as the insets a section pass flows against. */
export function contentInsetsOf(page: PageRecord): PageContentInsets {
  const top = page.contentBox.y - page.box.y;
  const left = page.contentBox.x - page.box.x;
  return {
    top,
    bottom: page.box.height - top - page.contentBox.height,
    height: page.contentBox.height,
    left,
    right: page.box.width - left - page.contentBox.width,
  };
}

/**
 * Whether a floating table laid out after the section mark covers text on its sheet: the
 * section's own, or on a continued section's first sheet the text earlier sections left there
 * (`host`). The wrap search settles that way when the table pushes its anchor off the
 * sheet and then follows it back, and earlier sections never wrap around it. The table then
 * belongs on the next sheet, with the next section.
 */
export function hostedFloatsCoverText(
  { pages }: { readonly pages: readonly PageRecord[] },
  slice: readonly OoxmlElement[],
  count: number,
  host: { readonly fragments?: readonly BlockFragmentRecord[] } | undefined
): boolean {
  if (count <= 0) return false;
  const hostFragments = host?.fragments ?? [];
  const floats = slice.slice(-count);
  const ids = new Set(floats.map((table) => table.id));
  const flowText = (fragment: BlockFragmentRecord): boolean =>
    fragment.kind === 'paragraph'
      ? !fragment.outOfFlow
      : fragment.kind === 'table' && !fragment.floatingWrap && !ids.has(fragment.tableId);
  const covers = (table: LayoutBox, box: LayoutBox): boolean =>
    box.y < table.y + table.height - 0.5 &&
    table.y < box.y + box.height - 0.5 &&
    box.x < table.x + table.width - 0.5 &&
    table.x < box.x + box.width - 0.5;
  return pages.some((page, index) =>
    page.fragments.some(
      (table) =>
        table.kind === 'table' &&
        ids.has(table.tableId) &&
        [...page.fragments, ...(index === 0 ? hostFragments : [])].some(
          (fragment) => flowText(fragment) && covers(table.box, fragment.box)
        )
    )
  );
}
