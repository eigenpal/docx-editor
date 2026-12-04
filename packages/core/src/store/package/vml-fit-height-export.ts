// Write the laid-out height of a VML text box that fits its text, on save.
//
// A legacy VML shape (`v:rect`, ECMA-376 Part 4, 19.1.2.16; `v:shape`, 19.1.2.19, and the
// other shape elements) carries its size in the CSS `style` attribute: `height` is the height
// of its containing block. Its `v:textbox` (19.1.2.22) can ask the shape to fit its text with
// the style key `mso-fit-shape-to-text`, which the standard does not define. Layout then sizes
// the box to its story, and the saved file has to say the same height, or a reader that keeps
// the authored size shows a box that clips or leaves a gap.
//
// The heights come from the editor's layout, so this runs on an export snapshot only: the live
// tree keeps the authored value, no edit or undo step is made, and every untouched part and
// subtree is shared by reference. Only the `height` declaration changes; every other declaration
// keeps its spelling and order.

import { replaceNodesForExport } from './export-node-replace.ts';
import { findNode } from './ooxml-edit.ts';
import type { OoxmlPackage } from './ooxml-package.ts';
import { WML_NAMESPACE_URI } from './ooxml-shared.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from './ooxml-tree.ts';
import { VML, VML_SHAPE_ELEMENTS, attribute, children, named, off } from './legacy-vml-values.ts';

/** A height change smaller than this, in points, is rounding: the authored value stays. */
const HEIGHT_TOLERANCE_PT = 0.05;
/** Declarations a style may hold before it counts as malformed and is left alone. */
const MAX_DECLARATIONS = 64;

/** The style declarations in order, or null when one is malformed or there are too many. */
function declarations(style: string): [string, string][] | null {
  const out: [string, string][] = [];
  for (const part of style.split(';')) {
    if (!part.trim()) continue;
    const colon = part.indexOf(':');
    if (colon < 1 || out.length >= MAX_DECLARATIONS) return null;
    out.push([part.slice(0, colon).trim(), part.slice(colon + 1).trim()]);
  }
  return out;
}

/** A CSS length in points; NaN for `auto`, a percentage, or a relative unit. */
function lengthPt(value: string): number {
  const match = /^(-?\d{1,9}(?:\.\d{1,9})?)(pt|in|cm|mm|pc|px)?$/i.exec(value.trim());
  if (!match) return Number.NaN;
  const number = Number(match[1]);
  switch ((match[2] ?? 'px').toLowerCase()) {
    case 'pt':
      return number;
    case 'in':
      return number * 72;
    case 'cm':
      return (number * 72) / 2.54;
    case 'mm':
      return (number * 72) / 25.4;
    case 'pc':
      return number * 12;
    default:
      return number * 0.75;
  }
}

/** The shape under `w:pict` whose `v:textbox` fits the shape to its text, or null. */
function fittingShape(pict: OoxmlElement): OoxmlElement | null {
  const shapes = children(pict).filter(
    (child) => child.namespaceUri === VML && VML_SHAPE_ELEMENTS.has(child.localName)
  );
  if (shapes.length !== 1) return null;
  const shape = shapes[0]!;
  const textbox = children(shape).find((child) => named(child, VML, 'textbox'));
  if (!textbox) return null;
  const fit = declarations(attribute(textbox, 'style') ?? '')?.find(
    ([key]) => key.toLowerCase() === 'mso-fit-shape-to-text'
  );
  return fit && !off(fit[1]) ? shape : null;
}

/** `shape` with its style height set to `heightPt`, or null when nothing should change. */
function withHeight(shape: OoxmlElement, heightPt: number): OoxmlElement | null {
  const style = attribute(shape, 'style');
  const list = style === undefined ? null : declarations(style);
  if (!list) return null;
  const heights = list.filter(([key]) => key.toLowerCase() === 'height');
  if (heights.length !== 1) return null;
  const authored = lengthPt(heights[0]![1]);
  if (!Number.isFinite(authored) || Math.abs(authored - heightPt) < HEIGHT_TOLERANCE_PT) {
    return null;
  }
  const value = `${Number(heightPt.toFixed(2))}pt`;
  const next = list.map(([key, old]) => `${key}:${key.toLowerCase() === 'height' ? value : old}`);
  return {
    ...shape,
    attributes: shape.attributes.map((item) =>
      item.namespaceUri === '' && item.localName === 'style'
        ? { ...item, value: next.join(';') }
        : item
    ),
  } as OoxmlElement;
}

function isPict(node: OoxmlNode | null): node is OoxmlElement {
  return node !== null && named(node, WML_NAMESPACE_URI, 'pict');
}

/** One laid-out text box: the `w:pict` node, the part that holds it, and its height. */
export interface LaidOutVmlTextboxHeight {
  readonly partName: string;
  readonly pictId: string;
  readonly heightPt: number;
}

/**
 * `pkg` with each fitting VML text box under the named `w:pict` nodes set to its laid-out
 * height in points. A node that is not such a box, a malformed or missing `height`, a
 * non-absolute length, and a change within rounding are left as they are. Returns `pkg` itself
 * when nothing changes.
 */
export function withFittedVmlTextboxHeights(
  pkg: OoxmlPackage,
  heights: readonly LaidOutVmlTextboxHeight[]
): OoxmlPackage {
  const byPart = new Map<string, Map<string, OoxmlNode>>();
  for (const { partName, pictId, heightPt } of heights) {
    if (!Number.isFinite(heightPt) || heightPt <= 0) continue;
    const part = pkg.parts.get(partName);
    const pict = part ? findNode(part, pictId) : null;
    if (!isPict(pict)) continue;
    const shape = fittingShape(pict);
    const replacement = shape ? withHeight(shape, heightPt) : null;
    if (!shape || !replacement) continue;
    const replacements = byPart.get(partName) ?? new Map<string, OoxmlNode>();
    replacements.set(shape.id, replacement);
    byPart.set(partName, replacements);
  }
  if (byPart.size === 0) return pkg;
  const parts = new Map<string, OoxmlPart>(pkg.parts);
  for (const [name, replacements] of byPart) {
    const replaced = replaceNodesForExport(pkg.parts.get(name)!, replacements);
    if (replaced) parts.set(name, replaced);
  }
  return Object.freeze({ ...pkg, parts });
}
