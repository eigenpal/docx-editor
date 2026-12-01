// The paint properties of one math run: its text color, highlight, and shading.

import type { EquationExpression } from '@docx-editor.dev/core/store';
import { resolveOoxmlShadingFill } from './ooxml-shading.ts';
import type { ResolvedRunStyle } from './run-style.ts';

type TextFormat = Extract<EquationExpression, { readonly kind: 'text' }>['format'];

/**
 * The run style fields that a math run's own `w:color` (ISO/IEC 29500-1 17.3.2.6),
 * `w:highlight` (17.3.2.15), and `w:shd` (17.3.2.32) set. A property that the run does not name
 * keeps the value of the text around the equation. `auto` and `none` clear the color and the
 * highlight, and shading without a fill clears the shading, as in body text.
 */
export function equationRunPaint(
  format: TextFormat
): Partial<Pick<ResolvedRunStyle, 'color' | 'highlight' | 'shading'>> {
  if (
    !format ||
    (format.color === undefined && format.highlight === undefined && format.shading === undefined)
  )
    return {};
  const shading = format.shading;
  return {
    ...(format.color === undefined ? {} : { color: format.color === 'auto' ? null : format.color }),
    ...(format.highlight === undefined
      ? {}
      : { highlight: format.highlight === 'none' ? null : format.highlight }),
    ...(shading === undefined
      ? {}
      : {
          shading:
            resolveOoxmlShadingFill({
              val: shading.pattern,
              ...(shading.color === undefined ? {} : { color: shading.color }),
              ...(shading.fill === undefined ? {} : { fill: shading.fill }),
              ...(shading.themeColor === undefined ? {} : { themeColor: shading.themeColor }),
            }) ?? null,
        }),
  };
}
