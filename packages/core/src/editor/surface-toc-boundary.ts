import { findNode, type OoxmlPart } from '@docx-editor.dev/core/store';
import { geometryOfSection, type SectionProperties } from '../layout/section-properties.ts';
import { pageMarginSettingsFrom } from '../layout/page-margin-settings.ts';
import { selectionRects } from '../layout/selection-rects.ts';
import { rangesForToc, tocControlId } from './surface-toc-ranges.ts';
// TOC hover geometry for both authored content controls and plain complex fields.
import { contentControlsInLayout } from '../layout/semantic-interaction.ts';
import type { DetectedToc } from '../store/package/toc-detect.ts';
import { paragraphFragmentsOf } from '../layout/semantic-record-queries.ts';
import type {
  ContentControlBoundaryRecord,
  LayoutBox,
  PageRecord,
  SemanticLayout,
  TextMeasurer,
} from '../layout/semantic-records.ts';
import { paragraphContentBounds } from '../layout/paragraph-content-bounds.ts';

// Each full TOC entry (ECMA-376 Part 1 §17.16.5.68) occupies a w:p
// (CT_P, §17.3.1.22). Reuse its body-relative bounds only while both
// the set of whole paragraphs and the immutable page fragments match.
// Partial w:fldChar ranges (CT_FldChar, §17.16.18) always use live offsets.
interface TocPageBounds {
  readonly ids: ReadonlySet<string>;
  readonly pages: WeakMap<PageRecord['fragments'], readonly LayoutBox[]>;
}

const boundsByStart = new WeakMap<object, TocPageBounds>();

function boundsForEntries(part: OoxmlPart, toc: DetectedToc, ids: Set<string>): TocPageBounds {
  const start = findNode(part, toc.beginParagraphId);
  const known = start && boundsByStart.get(start);
  if (known && known.ids.size === ids.size && [...ids].every((id) => known.ids.has(id)))
    return known;
  const next: TocPageBounds = { ids, pages: new WeakMap() };
  if (start) boundsByStart.set(start, next);
  return next;
}

// A margin-relative w:ptab (CT_PTab, §17.3.3.23) becomes a printed w:tab
// (CT_TabStop, §17.3.1.37) when a TOC level is created or customized. Use
// the print layout fallback when w:pgMar (CT_PageMar, §17.6.11) consumes the sheet.
export function printedTocWidth(
  section: SectionProperties,
  settings: Parameters<typeof pageMarginSettingsFrom>[0]
): number {
  const { width, margin } = geometryOfSection(section, pageMarginSettingsFrom(settings));
  return width - margin.left - margin.right;
}

const startPages = new WeakMap<SemanticLayout, Map<string, number | null>>();

/**
 * The page where the content control `controlId` starts, including a synthetic boundary during progressive open. A
 * table of contents shows its label tab only there: on a page it continues to, a tab on top
 * of the region would cover that page's header.
 */
export function controlStartPage(layout: SemanticLayout, controlId: string): number | null {
  let cache = startPages.get(layout);
  if (!cache) startPages.set(layout, (cache = new Map()));
  if (cache.has(controlId)) return cache.get(controlId)!;
  let start: number | null = null;
  for (const [index, page] of layout.pages.entries()) {
    if (page.contentControls?.some((control) => control.id === controlId)) {
      start = index;
      break;
    }
  }
  cache.set(controlId, start);
  return start;
}

export function tocBoundaryForLayout(
  toc: DetectedToc,
  currentLayout: SemanticLayout,
  part: OoxmlPart,
  measurer: TextMeasurer
): {
  readonly tocId: string;
  readonly boundary: ContentControlBoundaryRecord;
  readonly additional: boolean;
} | null {
  const existing = toc.contentControlId
    ? contentControlsInLayout(currentLayout).find((control) => control.id === toc.contentControlId)
    : undefined;
  const ranges = rangesForToc(part, toc.id);
  const partial = ranges.some((range) => range.start > 0 || range.end < range.length);
  if (existing && !partial) return { tocId: toc.id, boundary: existing, additional: false };

  const ids = new Set<string>();
  for (const range of ranges) {
    if (range.start === 0 && range.end === range.length) ids.add(range.paragraphId);
  }
  const bounds = boundsForEntries(part, toc, ids);
  const partialRects = ranges
    .filter((range) => range.start > 0 || range.end < range.length)
    .flatMap((range) =>
      selectionRects(
        currentLayout,
        {
          anchor: { paragraphId: range.paragraphId, offset: range.start },
          head: { paragraphId: range.paragraphId, offset: range.end },
        },
        [range.paragraphId],
        measurer
      )
    );
  const fragments = currentLayout.pages.flatMap((page) => {
    let boxes = bounds.pages.get(page.fragments);
    if (!boxes) {
      boxes = paragraphFragmentsOf(page)
        .filter((fragment) => ids.has(fragment.paragraphId))
        .map(paragraphContentBounds);
      bounds.pages.set(page.fragments, boxes);
    }
    if (partialRects.length)
      boxes = [...boxes, ...partialRects.filter((rect) => rect.pageIndex === page.index)];
    if (boxes.length === 0) return [];
    const left = Math.min(...boxes.map((box) => box.x));
    const top = Math.min(...boxes.map((box) => box.y));
    const right = Math.max(...boxes.map((box) => box.x + box.width));
    const bottom = Math.max(...boxes.map((box) => box.y + box.height));
    return [
      {
        pageIndex: page.index,
        box: { x: left, y: top, width: right - left, height: bottom - top },
      },
    ];
  });
  if (fragments.length === 0) return null;
  // A progressive open can already show the rows of a w:sdt (CT_SdtBlock,
  // ECMA-376 §17.5.2.29) before its final boundary exists. The temporary
  // boundary must use the same id as the caret, keyboard and pointer.
  const id = tocControlId(toc, part);
  let starts = startPages.get(currentLayout);
  if (!starts) startPages.set(currentLayout, (starts = new Map()));
  starts.set(id, fragments[0]!.pageIndex);
  return {
    tocId: toc.id,
    additional: true,
    boundary: {
      id,
      controlType: 'richText',
      lock: 'unlocked',
      effectiveLock: 'unlocked',
      placeholder: false,
      bound: false,
      nestingDepth: 0,
      level: 'block',
      fragments,
    },
  };
}
