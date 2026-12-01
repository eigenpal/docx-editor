// The paint properties of one math run: its text color and highlight.

import type { EquationExpression } from '@docx-editor.dev/core/store';
import type { ResolvedRunStyle } from './run-style.ts';

type TextFormat = Extract<EquationExpression, { readonly kind: 'text' }>['format'];

/**
 * The run style fields that a math run's own `w:color` (ISO/IEC 29500-1 17.3.2.6) and
 * `w:highlight` (17.3.2.15) set. A property that the run does not name keeps the value of
 * the text around the equation. `auto` and `none` clear the color and the highlight.
 */
export function equationRunPaint(
  format: TextFormat
): Partial<Pick<ResolvedRunStyle, 'color' | 'highlight'>> {
  if (!format || (format.color === undefined && format.highlight === undefined)) return {};
  return {
    ...(format.color === undefined ? {} : { color: format.color === 'auto' ? null : format.color }),
    ...(format.highlight === undefined
      ? {}
      : { highlight: format.highlight === 'none' ? null : format.highlight }),
  };
}
