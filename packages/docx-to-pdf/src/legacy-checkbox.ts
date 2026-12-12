/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { automaticTextColor, type SemanticSpanVisit } from '@docx-editor.dev/core/layout';
import { color, number as n } from './context.ts';

/** The border of the box, as a share of its side (the editor's 0.0625em). */
const BORDER_EM = 0.0625;
/** The stroke of the X in a checked box, as a share of its side. */
const CROSS_EM = 0.08;

/**
 * PDF operators that draw a legacy FORMCHECKBOX (ECMA-376 Part 1 §17.16.5.20) as a square box,
 * or `undefined` for any other span. The box is one em of the check box size (`w:size`,
 * §17.16.29, or the run size with `w:sizeAuto`, §17.16.30) and sits in the middle of the span,
 * whose advance is one line height of the run's face at that size. A checked box (`w:checked`,
 * §17.16.8, or `w:default`, §17.16.12) adds an X. The editor paints the same box.
 */
export function legacyCheckboxOperators(
  visit: SemanticSpanVisit,
  pageHeightPt: number
): string | undefined {
  const { span, storyOrigin } = visit;
  const field = span.fieldAtom?.formControl;
  if (field?.kind !== 'checkbox') return undefined;
  const side = span.style.fontSizePt;
  if (!(side > 0)) return undefined;
  const ink = color(span.style.color ?? automaticTextColor(visit.paragraph.shading ?? null));
  const centerX = storyOrigin.x - visit.page.box.x + span.box.x + span.box.width / 2;
  const centerY =
    pageHeightPt - (storyOrigin.y - visit.page.box.y + span.box.y + span.box.height / 2);
  const border = side * BORDER_EM;
  const left = centerX - side / 2;
  const bottom = centerY - side / 2;
  // The border lies inside the box, as `box-sizing: border-box` draws it on screen.
  const inner = side - border;
  let ops =
    `q ${ink} RG ${n(border)} w 0 J 0 j ` +
    `${n(left + border / 2)} ${n(bottom + border / 2)} ${n(inner)} ${n(inner)} re S`;
  if (field.checked) {
    const reach = side / 2 - border;
    ops +=
      ` ${n(side * CROSS_EM)} w ` +
      `${n(centerX - reach)} ${n(centerY - reach)} m ${n(centerX + reach)} ${n(centerY + reach)} l S ` +
      `${n(centerX - reach)} ${n(centerY + reach)} m ${n(centerX + reach)} ${n(centerY - reach)} l S`;
  }
  return `${ops} Q`;
}
