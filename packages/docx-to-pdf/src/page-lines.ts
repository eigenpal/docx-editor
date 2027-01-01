/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import {
  everyStoryOrder,
  forEachSemanticSpan,
  forEachSemanticStory,
  forEachStoryParagraphFragment,
  lineSegmentsForExport,
  type LineRecord,
  type PageRecord,
  type ParagraphFragmentRecord,
  type SemanticLayout,
  type SemanticSpanVisit,
  type StyleSpanRecord,
} from '@docx-editor.dev/core/layout';

/** The span visits of one page by line, in story order. */
export type PageLines = Map<LineRecord, SemanticSpanVisit[]>;

/**
 * Reads the spans of a layout in the order `forEachSemanticSpan` visits them.
 *
 * A resolved view can lay several w:p elements (CT_P, ECMA-376 Part 1 §17.3.1.22) out as one
 * line. Their spans follow the paragraph order of the whole document, which one page cannot
 * supply. Most layouts have no such line, so the order is built on first use.
 */
export class LayoutSpans {
  private order: Map<string, number> | undefined;
  constructor(private readonly layout: SemanticLayout) {}

  /**
   * The visits of one page. A visit describes one painted span, so paint reads them for one
   * page at a time and drops them with the page. `visited` runs once for each visit.
   */
  onPage(page: PageRecord, visited: () => void): PageLines {
    const lines: PageLines = new Map();
    const shared = new Set<SemanticSpanVisit[]>();
    forEachSemanticSpan(
      { ...this.layout, pages: [page] },
      (visit) => {
        visited();
        const group = lines.get(visit.line);
        if (!group) {
          lines.set(visit.line, [visit]);
          return;
        }
        if (visit.paragraphId !== group[0]!.paragraphId) shared.add(group);
        group.push(visit);
      },
      { spanlessMarkers: true }
    );
    for (const group of shared) this.inDocumentOrder(group);
    return lines;
  }

  /** The spans of each line with their paragraph, without the visits that only paint needs. */
  forEachLine(
    read: (paragraph: ParagraphFragmentRecord, spans: readonly StyleSpanRecord[]) => void
  ): void {
    forEachSemanticStory(this.layout, ({ host }) =>
      forEachStoryParagraphFragment(host, (paragraph) => {
        for (const line of paragraph.lines) {
          const segments = lineSegmentsForExport(line);
          const ordered = segments.length < 2 ? segments : this.inDocumentOrder([...segments]);
          for (const { spans } of ordered) read(paragraph, spans);
        }
      })
    );
  }

  private inDocumentOrder<T extends { readonly paragraphId: string }>(items: T[]): T[] {
    const order = (this.order ??= new Map(
      everyStoryOrder(this.layout).map((id, index) => [id, index])
    ));
    const rank = (item: T): number => order.get(item.paragraphId) ?? Number.MAX_SAFE_INTEGER;
    return items.sort((a, b) => rank(a) - rank(b));
  }
}
