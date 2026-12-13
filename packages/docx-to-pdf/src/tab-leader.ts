/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import {
  TAB_LEADER_GLYPH,
  tabLeaderPattern,
  type SemanticSpanVisit,
} from '@docx-editor.dev/core/layout';
import { number as n, type Work } from './context.ts';

export interface RepeatedGlyph {
  at?: (absoluteX: number) => string;
  /** An optional space fills an existing gap. A subset can omit that glyph. */
  readonly padding?: true;
}

/**
 * ECMA-376 Part 1, 17.3.1.37, 17.3.3.32 and 17.18.85. A w:tab (CT_Empty)
 * uses the leader (ST_TabTlc) of its stop (w:tab, CT_TabStop). The pattern
 * holds complete glyphs only. Represent the unfilled ends as spaces so
 * copied labels and page numbers stay separate from the repeated characters.
 */
export function tabLeaderOperators(
  visit: SemanticSpanVisit,
  height: number,
  work: Work,
  paint: (part: SemanticSpanVisit, repeat?: RepeatedGlyph) => string
): string {
  const glyph = TAB_LEADER_GLYPH.get(visit.span.tabLeader!);
  if (!glyph || visit.absoluteBox.width <= 0) return '';
  const advance = visit.span.tabLeaderAdvancePt;
  if (!advance || advance <= 0) {
    work.report('tab-leader-metrics', 'Tab leader has no measured advance', visit.page.index);
    return '';
  }
  const x = visit.absoluteBox.x - visit.page.box.x;
  const pattern = tabLeaderPattern(
    visit.textboxDepth ? visit.span.box.x : x,
    visit.absoluteBox.width,
    advance
  );
  const y =
    height - (visit.storyOrigin.y + visit.line.box.y - visit.page.box.y) - visit.line.box.height;
  const out = [
    `q ${n(x)} ${n(y)} ${n(visit.absoluteBox.width)} ${n(visit.line.box.height)} re W n`,
  ];
  const absoluteBox = { ...visit.absoluteBox, width: advance };
  const glyphVisit = {
    ...visit,
    absoluteBox,
    span: {
      ...visit.span,
      text: glyph,
      tabLeader: undefined,
      style: {
        ...visit.span.style,
        characterSpacingPt: 0,
        underline: null,
        bold: visit.span.tabLeader === 'heavy' || visit.span.style.bold,
      },
    },
  };
  const gap = (offset: number, width: number) => {
    if (width <= 1e-6 || !pattern.count) return;
    const style = { ...glyphVisit.span.style, strike: false, doubleStrike: false };
    out.push(
      paint(
        {
          ...glyphVisit,
          absoluteBox: { ...absoluteBox, x: visit.absoluteBox.x + offset, width },
          span: { ...glyphVisit.span, text: ' ', style },
        },
        { padding: true }
      )
    );
  };
  gap(0, pattern.offsetPt);
  const repeat: RepeatedGlyph = {};
  for (let i = 0; i < pattern.count; i++) {
    work.tick();
    absoluteBox.x = visit.absoluteBox.x + pattern.offsetPt + i * advance;
    out.push(repeat.at ? repeat.at(absoluteBox.x) : paint(glyphVisit, repeat));
  }
  const end = pattern.offsetPt + pattern.count * advance;
  gap(end, visit.absoluteBox.width - end);
  out.push('Q');
  return out.join('\n');
}
