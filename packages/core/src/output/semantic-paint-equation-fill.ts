// The character fill of a whole equation.
//
// Each math run (`m:r`, ECMA-376 Part 1, 22.1.2.87) paints its own highlight (`w:highlight`,
// 17.3.2.15) or character shading (`w:shd`, 17.3.2.32) behind its glyphs. Operator spacing and
// structure gaps sit between those boxes, so an equation whose runs all share one fill would
// show gaps of page color. When every text part shares one fill, the equation's line extent
// takes it, as the text beside the equation fills its whole extent.

import type { EquationGeometry, ResolvedRunStyle } from '@docx-editor.dev/core/layout';
import { equationChildren } from '../layout/equation-ink.ts';
import { HIGHLIGHT_COLOR_HEX } from './semantic-paint-highlight-colors.ts';

const HEX = /^[0-9A-Fa-f]{6}$/;

/** The fill one text part paints: its known highlight, else its character shading. */
interface PartFill {
  readonly color: string;
  readonly highlight?: string;
}

function partFill(style: ResolvedRunStyle | undefined): PartFill | null {
  if (!style) return null;
  const highlight = style.highlight ? HIGHLIGHT_COLOR_HEX.get(style.highlight) : undefined;
  if (highlight && style.highlight) return { color: highlight, highlight: style.highlight };
  if (style.shading && HEX.test(style.shading)) return { color: `#${style.shading}` };
  return null;
}

/**
 * The fill every text part of `geometry` shares, or null when a part has none or the parts
 * differ. The walk visits each part once, so its cost follows the equation's part count,
 * which equation layout bounds.
 */
export function uniformEquationFill(geometry: EquationGeometry): PartFill | null {
  let shared: PartFill | undefined;
  const pending: EquationGeometry[] = [geometry];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (node.kind === 'text' || node.kind === 'fallback') {
      // A part without text paints no box, so it does not take part.
      if (node.text.length === 0) continue;
      const fill = partFill(node.runStyle);
      if (!fill) return null;
      if (shared === undefined) shared = fill;
      else if (shared.color !== fill.color || shared.highlight !== fill.highlight) return null;
      continue;
    }
    pending.push(...equationChildren(node));
  }
  return shared ?? null;
}
