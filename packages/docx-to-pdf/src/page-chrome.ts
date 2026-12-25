/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { ResolvedRevisionMarkup } from '@docx-editor.dev/core/editor';
import type { ExportSemanticLayout } from '@docx-editor.dev/core/export';
import type { PageRecord } from '@docx-editor.dev/core/layout';
import { collectPageChangeBars } from '@docx-editor.dev/core/output';
import { FAITHFUL_RULES, rule } from './border-rule.ts';
import { color, number as n, rect, type Work } from './context.ts';
import { markupColor } from './revision-markup.ts';

/**
 * The marks of one page outside its stories: change bars, page borders, column separators, and
 * note separators. `height` is the gridded page height the text uses. `record.box.height` is
 * the ungridded layout value, and the two differ by up to half a device unit on A4.
 */
export function paintPageChrome(
  layout: ExportSemanticLayout,
  record: PageRecord,
  height: number,
  work: Work,
  out: string[],
  borderOut: string[],
  revisionMarkup: ResolvedRevisionMarkup,
  authorSlots: ReadonlyMap<string, number>
): void {
  const simple = layout.reviewDisplayMode === 'simple-markup';
  // All Markup draws changed-line bars by default, as Simple Markup does.
  if (layout.displayMode === 'all-markup' || simple) {
    const bars = collectPageChangeBars(
      record,
      1,
      simple ? 'simple-markup' : 'all-markup',
      false,
      revisionMarkup,
      layout.facingPages
    );
    for (const bar of bars.runs) {
      const ink = markupColor(
        revisionMarkup.changedLines.color,
        authorSlots.get(bar.author ?? '') ?? 0,
        simple ? 'EA3425' : '000000'
      );
      out.push(
        `${color(ink)} rg ${n(bars.left)} ${n(height - bar.bottom)} ${simple ? '1.5' : '0.72'} ${n(bar.bottom - bar.top)} re f`
      );
    }
  }
  if (record.pageBorders) {
    for (const border of record.pageBorders.strokes) {
      if (!FAITHFUL_RULES.has(border.edge.val) || border.edge.shadow)
        work.report(
          'page-border-style',
          `Unsupported page border: ${border.edge.val}`,
          record.index
        );
      borderOut.push(rule(border.box, border.edge.color, border.edge.val, 0, 0, height));
    }
  }
  for (const separator of record.columnSeparators ?? [])
    out.push(
      `0 0 0 rg ${rect(separator, record.contentBox.x - record.box.x, record.contentBox.y - record.box.y, height, true)} f`
    );
  for (const area of [record.footnotes, record.endnotes]) {
    if (area?.fallbackReason === 'note-continuation-notice-height-cap')
      work.report(
        area.fallbackReason,
        'Continuation notice exceeds the available page height',
        record.index
      );
    // The separator, then the separator of each later end-note run on the page.
    for (const sep of area ? [area.separator, ...(area.laterSeparators ?? [])] : []) {
      if (!sep || !(sep.ruleStyle || sep.synthetic)) continue;
      for (const offset of sep.ruleStyle === 'double' ? [0, 2] : [0])
        out.push(
          `${color(sep.ruleColor)} rg ${rect({ ...sep.box, y: sep.box.y + offset, height: sep.ruleStyle === 'double' ? 0.75 : sep.box.height }, -record.box.x, -record.box.y, height, true)} f`
        );
    }
  }
}
