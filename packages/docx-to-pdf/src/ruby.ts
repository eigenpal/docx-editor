/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { SemanticSpanVisit } from '@docx-editor.dev/core/layout';
import type { PDFPage } from 'pdf-lib';
import { color, number, pageHeight, rect, type Work } from './context.ts';
import { HIGHLIGHTS } from './highlight-colors.ts';
import type { TextWriter } from './text.ts';

/** Draw w:ruby (CT_Ruby, ECMA-376 Part 1 §17.3.3.25) at the same baselines as the editor. */
export function paintRuby(
  visit: SemanticSpanVisit,
  page: PDFPage,
  text: TextWriter,
  work: Work,
  markupFill?: string
): string {
  const { geometry, runs } = visit.span.ruby!;
  const top = visit.storyOrigin.y + visit.line.box.y + visit.line.baseline - geometry.baseline;
  const fills: string[] = [];
  const out: string[] = [];
  for (const run of runs) {
    work.tick();
    const box = {
      x: visit.absoluteBox.x + run.box.x,
      y: top + run.box.y,
      width: run.rotated ? run.box.height : run.box.width,
      height: run.rotated ? run.box.width : run.box.height,
    };
    // Paint the final box before rotating the text. A revision wash takes
    // priority over w:highlight (CT_Highlight, §17.3.2.15), then w:shd
    // (CT_Shd, §17.3.2.32). Keep both levels' fills behind all glyphs.
    const fill = markupFill ?? HIGHLIGHTS[run.style.highlight ?? ''] ?? run.style.shading;
    if (fill && run.box.width > 0 && run.box.height > 0) {
      const area = rect(
        run.box,
        visit.absoluteBox.x - visit.page.box.x,
        top - visit.page.box.y,
        pageHeight(page),
        true
      );
      fills.push(color(fill) + ' rg ' + area + ' f');
    }
    const span = {
      ...visit.span,
      ruby: undefined,
      text: run.text,
      style: run.style,
      box,
      glyphOffsetPt: 0,
    };
    const painted = text.paint(
      {
        ...visit,
        span,
        storyOrigin: { x: 0, y: 0 },
        line: { ...visit.line, box: { ...visit.line.box, y: box.y }, baseline: run.baseline },
        absoluteBox: box,
      },
      page
    );
    if (run.rotated && painted) {
      // Rotate the original top left corner onto the top right of the
      // reserved box. PDF coordinates increase upward from the page bottom.
      const left = box.x - visit.page.box.x;
      const up = pageHeight(page) - (box.y - visit.page.box.y);
      out.push(
        'q 0 -1 1 0 ' +
          number(left + run.box.width - up) +
          ' ' +
          number(up + left) +
          ' cm\n' +
          painted +
          '\nQ'
      );
    } else out.push(painted);
    // A wholly missing run returns no operators. Keep its missing
    // characters out of the enclosing ActualText region, too.
    if ((!painted && run.text.length) || text.incomplete.has(span)) text.incomplete.add(visit.span);
  }
  return fills.concat(out).join('\n');
}
