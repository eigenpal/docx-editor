/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { SemanticSpanVisit } from '@docx-editor.dev/core/layout';
import type { PDFPage } from 'pdf-lib';
import type { TextWriter } from './text.ts';

/** Give an existing gap a space for text extraction. It has no ink, decoration, or annotation. */
export function separatorGlyph(
  text: TextWriter,
  page: PDFPage,
  visit: SemanticSpanVisit,
  x: number,
  width: number
): string {
  if (width <= 0.001) return '';
  const { span } = visit;
  return text.paint(
    {
      ...visit,
      absoluteBox: { ...visit.absoluteBox, x, width },
      span: {
        range: span.range,
        props: [],
        text: ' ',
        box: { ...span.box, x: x - visit.storyOrigin.x, width },
        fontSlot: span.fontSlot,
        style: { ...span.style, underline: null, strike: false, doubleStrike: false },
      },
    },
    page,
    true,
    { padding: true }
  );
}
