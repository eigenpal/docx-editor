// w:doNotDisplayPageBoundaries (CT_OnOff, ECMA-376 Part 1 §17.15.1.35).
// Pagination still uses the full sheets, including running stories. Only the displayed
// sheet changes. Body fragments and control boxes are relative to the content box.
import { remapPage } from './hf-layout.ts';
import type { PageRecord, SemanticLayout } from './semantic-records.ts';

// A format preview copies the displayed layout, sometimes with a single
// sheet. Keep its page spacing through those copies without retaining the source.
const compactDisplay = Symbol('compact-display');
export function hasCompactPages(layout: SemanticLayout): boolean {
  return compactDisplay in layout;
}

function compactPage(page: PageRecord, y: number): PageRecord {
  const origin = page.contentBox.y;
  let top = 0;
  let bottom = 1;
  // w:tblpPr (CT_TblPPr, §17.4.57) and w:framePr (CT_FramePr, §17.3.1.11)
  // can place a body fragment above the top margin.
  for (const { box } of page.fragments) {
    top = Math.min(top, box.y);
    bottom = Math.max(bottom, box.y + box.height);
  }
  // A wp:anchor (CT_Anchor, §20.4.2.3) can reach into either margin. Use the
  // painted bounds after resolving wp:positionV (CT_PosV, §20.4.2.11).
  for (const { paintBounds } of page.anchoredDrawings ?? []) {
    top = Math.min(top, paintBounds.y);
    bottom = Math.max(bottom, paintBounds.y + paintBounds.height);
  }
  for (const notes of [page.footnotes, page.endnotes]) {
    if (notes) bottom = Math.max(bottom, notes.box.y + notes.box.height - origin);
  }
  // An oversized float cannot lengthen a sheet. A note area can extend below the body.
  const height = Math.max(1, Math.min(bottom, page.box.y + page.box.height - origin));
  const inset = Math.max(0, Math.min(origin - page.box.y, -top));
  const shifted = remapPage(page, page.index, y + inset - (origin - page.box.y));
  return {
    ...shifted,
    id: page.id,
    box: { ...page.box, y, height: height + inset },
    contentBox: { ...page.contentBox, y: y + inset, height },
    header: undefined,
    footer: undefined,
    pageBorders: undefined,
    columnSeparators: page.columnSeparators?.map((rule) => ({
      ...rule,
      height: Math.max(0, Math.min(rule.height, height - rule.y)),
    })),
  };
}

/** Keep the full layout for incremental page reuse and for editing a running story. */
export function createCompactPages() {
  const sources = new WeakMap<SemanticLayout, SemanticLayout>();
  const shown = new WeakMap<SemanticLayout, SemanticLayout>();
  const pages = new WeakMap<PageRecord, PageRecord>();
  const full = (layout: SemanticLayout) => sources.get(layout) ?? layout;
  return {
    full,
    display(layout: SemanticLayout, editingFurniture: boolean): SemanticLayout {
      const source = full(layout);
      if (editingFurniture) return source;
      const previous = shown.get(source);
      if (previous) return previous;
      let y = 0;
      const compact = source.pages.map((page) => {
        let next = pages.get(page);
        if (!next || next.box.y !== y) {
          next = compactPage(page, y);
          pages.set(page, next);
        }
        y += next.box.height;
        return next;
      });
      const result = { ...source, pages: compact, [compactDisplay]: true };
      sources.set(result, source);
      shown.set(source, result);
      return result;
    },
  };
}
