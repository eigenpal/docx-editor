// The box that holds everything an equation paints.
//
// An `m:oMath` (ISO/IEC 29500-1 22.1.2.77, `CT_OMath`) claims a line extent that is tighter
// than its parts: the root box keeps only the ink and the math leading, while its text parts
// keep font boxes, and glyphs can overhang their advance (italic letters) or their font box.
// Chrome drawn around an equation (a selection, a content-control boundary, a popover anchor)
// needs the painted extent instead, so this module measures it without the DOM.
import type { EquationGeometry, EquationSpanRecord } from './equation-layout.ts';
import { equationChildren, equationInk, equationRules, graphemeInk } from './equation-ink.ts';
import { segmentGraphemes } from './grapheme.ts';
import type { LayoutBox, TextMeasurer } from './semantic-records.ts';

/** A box as its four edges, in points. */
interface Edges {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function extend(edges: Edges, left: number, top: number, right: number, bottom: number): void {
  if (!(right > left) || !(bottom > top)) return;
  if (left < edges.left) edges.left = left;
  if (top < edges.top) edges.top = top;
  if (right > edges.right) edges.right = right;
  if (bottom > edges.bottom) edges.bottom = bottom;
}

/**
 * Add the glyph ink of a text part, and say whether the measurer reported it. Its vertical ink is the union of its graphemes, scaled
 * about the fixed line of a grown delimiter. Its horizontal ink can pass its advance only at
 * its ends: before the first grapheme and after the last, as an italic letter's ink does.
 * Each grapheme's ink is read once per face and measurer.
 */
function addTextInk(
  edges: Edges,
  node: Extract<EquationGeometry, { kind: 'text' | 'fallback' }>,
  x: number,
  y: number,
  measurer: TextMeasurer
): boolean {
  const style = node.runStyle;
  if (!style || !measurer.textOutline || node.text.length === 0) return false;
  const ink = equationInk(node, measurer);
  if (ink.fromFontBox) return false;
  const baseline = y + node.baseline;
  const graphemes = segmentGraphemes(node.text);
  const first = graphemes[0];
  const last = graphemes[graphemes.length - 1];
  const firstInk = first ? graphemeInk(first.text, style, measurer) : null;
  const lastInk = last ? graphemeInk(last.text, style, measurer) : null;
  const left = x + Math.min(0, firstInk?.left ?? 0);
  const lastOrigin = x + node.box.width - (last ? measurer.measure(last.text, style) : 0);
  const right = Math.max(x + node.box.width, lastOrigin + (lastInk?.right ?? 0));
  extend(edges, left, baseline - ink.ascent, right, baseline + ink.descent);
  return true;
}

function visit(
  edges: Edges,
  node: EquationGeometry,
  parentX: number,
  parentY: number,
  measurer: TextMeasurer
): void {
  const x = parentX + node.box.x;
  const y = parentY + node.box.y;
  if (node.kind === 'text' || node.kind === 'fallback') {
    // The font box, as a text selection covers it, and glyph ink that reaches past it.
    extend(edges, x, y, x + node.box.width, y + node.box.height);
    addTextInk(edges, node, x, y, measurer);
    return;
  }
  for (const stroke of equationRules(node))
    extend(
      edges,
      x + stroke.x,
      y + stroke.y,
      x + stroke.x + stroke.width,
      y + stroke.y + stroke.height
    );
  if (node.kind === 'borderBox') {
    const half = node.thickness / 2;
    for (const line of node.diagonals)
      extend(
        edges,
        x + Math.min(line.x1, line.x2) - half,
        y + Math.min(line.y1, line.y2) - half,
        x + Math.max(line.x1, line.x2) + half,
        y + Math.max(line.y1, line.y2) + half
      );
  }
  for (const child of equationChildren(node)) visit(edges, child, x, y, measurer);
}

/**
 * The box that holds every painted part of `root`, relative to the top-left corner of the root
 * box. It always holds the root box, so `x` and `y` are zero or negative.
 *
 * Text parts give their font boxes, as a text selection covers them, and, when the measurer
 * reports outlines, their glyph ink, which catches italic overhang and glyphs taller than a
 * trimmed box. Rules and diagonal
 * strikes give their strokes.
 */
export function equationPaintBox(root: EquationGeometry, measurer: TextMeasurer): LayoutBox {
  const edges: Edges = { left: 0, top: 0, right: root.box.width, bottom: root.box.height };
  // Parts are placed in the root's own box, which starts at its origin.
  visit(edges, root, -root.box.x, -root.box.y, measurer);
  return Object.freeze({
    x: edges.left,
    y: edges.top,
    width: edges.right - edges.left,
    height: edges.bottom - edges.top,
  });
}

/**
 * The painted extent of an equation record, relative to the top-left corner of its
 * `geometry.box`. It always holds that box, so a record without a usable `paintBox` gives the
 * box itself.
 */
export function equationHostPaintBox(equation: EquationSpanRecord): LayoutBox {
  const { box } = equation.geometry;
  const paint = equation.paintBox;
  if (
    !paint ||
    !Number.isFinite(paint.x) ||
    !Number.isFinite(paint.y) ||
    !Number.isFinite(paint.width) ||
    !Number.isFinite(paint.height)
  )
    return { x: 0, y: 0, width: box.width, height: box.height };
  const left = Math.min(0, paint.x);
  const top = Math.min(0, paint.y);
  const right = Math.max(box.width, paint.x + paint.width);
  const bottom = Math.max(box.height, paint.y + paint.height);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * The drawn box of a span whose band is `band`: `{ paintBox }` when it holds an equation that
 * paints past the band, with the equation's baseline at `baselineY` in the same space, and
 * nothing otherwise. Chrome that outlines the span draws from it; hit tests keep the band.
 */
export function equationPaintField(
  band: LayoutBox,
  equation: EquationSpanRecord | undefined,
  baselineY: number
): { readonly paintBox?: LayoutBox } {
  if (!equation) return {};
  const paint = equationHostPaintBox(equation);
  const top = baselineY - equation.geometry.baseline + paint.y;
  const left = band.x + paint.x;
  const x = Math.min(band.x, left);
  const y = Math.min(band.y, top);
  const right = Math.max(band.x + band.width, left + paint.width);
  const bottom = Math.max(band.y + band.height, top + paint.height);
  if (
    x === band.x &&
    y === band.y &&
    right === band.x + band.width &&
    bottom === band.y + band.height
  )
    return {};
  return { paintBox: { x, y, width: right - x, height: bottom - y } };
}
