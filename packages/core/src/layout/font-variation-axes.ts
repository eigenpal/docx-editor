// Variable font axes, and the faces that only the browser can measure.
//
// Font bytes are file-supplied: every `fvar` read is range-checked against the table, and the
// axis count is capped.
//
// A run asks for a weight through `w:b` (`CT_OnOff`, ECMA-376 Part 1, §17.3.2.1) and for a
// family through `w:rFonts` (`CT_Fonts`, ECMA-376 Part 1, §17.3.2.26). A variable face answers
// that weight with one instance of its `wght` axis. The browser picks the instance from the
// face's registered weight, so shaping applies the same `wght` value, and measurement and paint
// use the same outlines and advances.

import { tableDirectoryBase, tableRange } from './sfnt-tables.ts';
import type { FontRequest } from './font-resource.ts';

/** One axis of a variable face, in user coordinates. */
export interface FontVariationAxis {
  readonly tag: string;
  readonly min: number;
  readonly default: number;
  readonly max: number;
}

const FVAR_TAG = 0x66766172;
const FVAR_HEADER_BYTES = 16;
const FVAR_AXIS_RECORD_BYTES = 20;
/** Most axes read from one face. The count is file-supplied; real faces have a handful. */
export const MAX_VARIATION_AXES = 64;

const NO_AXES: readonly FontVariationAxis[] = Object.freeze([]);

const tagOf = (value: number): string =>
  String.fromCharCode(
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff
  );

/**
 * The variation axes of face `faceIndex`, or an empty list for a static face.
 *
 * A malformed `fvar` (a header or axis array outside the table, an unknown major version, or
 * axis values out of order) reads as no axes. The shaper then draws the default instance, as a
 * font engine does for a face whose variation data does not parse.
 */
export function readFontVariationAxes(
  bytes: Uint8Array,
  faceIndex: number
): readonly FontVariationAxis[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const base = tableDirectoryBase(view, bytes.byteLength, faceIndex);
  if (base === null) return NO_AXES;
  const table = tableRange(view, bytes.byteLength, base, FVAR_TAG, FVAR_HEADER_BYTES);
  if (table === null) return NO_AXES;
  const { offset, length } = table;
  if (view.getUint16(offset) !== 1) return NO_AXES;
  const axesOffset = view.getUint16(offset + 4);
  const axisCount = view.getUint16(offset + 8);
  const axisSize = view.getUint16(offset + 10);
  if (axisCount === 0 || axisCount > MAX_VARIATION_AXES || axisSize < FVAR_AXIS_RECORD_BYTES) {
    return NO_AXES;
  }
  if (axesOffset < FVAR_HEADER_BYTES || axesOffset + axisCount * axisSize > length) return NO_AXES;
  const axes: FontVariationAxis[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < axisCount; index += 1) {
    const record = offset + axesOffset + index * axisSize;
    const tag = tagOf(view.getUint32(record));
    const min = view.getInt32(record + 4) / 65536;
    const value = view.getInt32(record + 8) / 65536;
    const max = view.getInt32(record + 12) / 65536;
    if (!(min <= value && value <= max)) return NO_AXES;
    // A repeated tag is not a valid face. The first record wins, as in a font engine.
    if (seen.has(tag)) continue;
    seen.add(tag);
    axes.push(Object.freeze({ tag, min, default: value, max }));
  }
  return Object.freeze(axes);
}

const clamp = (value: number, axis: FontVariationAxis): number =>
  Math.min(axis.max, Math.max(axis.min, value));

/**
 * The axis values that shaping applies to a face answering `request`: the `wght` axis at the
 * request's weight, clamped to the axis. Every other axis keeps its default, as the browser
 * keeps it for a face with no `font-variation-settings`. Empty for a static face.
 */
export function fontVariationCoordinates(
  axes: readonly FontVariationAxis[],
  request: FontRequest
): readonly (readonly [string, number])[] {
  const weight = axes.find((axis) => axis.tag === 'wght');
  return weight ? [['wght', clamp(request.weight, weight)]] : [];
}

/**
 * Whether the instance that answers `weight` is bold, for a face with a `wght` axis: an axis
 * value of 600 or more. Undefined for a face without that axis.
 */
export function variableFaceIsBold(
  axes: readonly FontVariationAxis[],
  weight: number
): boolean | undefined {
  const axis = axes.find((candidate) => candidate.tag === 'wght');
  return axis ? clamp(weight, axis) >= 600 : undefined;
}

/**
 * Why the browser, and not the shaper, must measure a face. Null for a face the shaper measures
 * as the browser paints it.
 *
 * - `aatShaping`: the face keeps its shaping rules only in `morx` (or `mort`), or its
 *   positioning only in `kerx` or `trak` (the AAT tables). The bundled shaper does not apply these tables. A
 *   browser applies them on some platforms only, so only the browser can say what it paints.
 * - `opticalSizeAxis`: the browser sets an `opsz` axis from the painted font size.
 *
 * An axis whose minimum equals its maximum never counts: it has one value in both paths.
 * - `widthAxis`: a `wdth` axis whose default is not 100, the value the browser sets for normal
 *   width.
 * - `slantAxis`: an `ital` or `slnt` axis in an italic face, or with a default other than 0 in
 *   an upright face. The browser sets these from the font style.
 */
export type BrowserMeasuredFaceReason =
  'aatShaping' | 'opticalSizeAxis' | 'widthAxis' | 'slantAxis';

/** See {@link BrowserMeasuredFaceReason}. */
export function browserMeasuredFaceReason(
  tables: ReadonlySet<string>,
  axes: readonly FontVariationAxis[],
  request: FontRequest
): BrowserMeasuredFaceReason | null {
  if ((tables.has('morx') || tables.has('mort')) && !tables.has('GSUB')) return 'aatShaping';
  if ((tables.has('kerx') || tables.has('trak')) && !tables.has('GPOS')) return 'aatShaping';
  for (const axis of axes) {
    // A pinned axis (min equal to max) has one value: the browser cannot set another.
    if (axis.min === axis.max) continue;
    if (axis.tag === 'opsz') return 'opticalSizeAxis';
    if (axis.tag === 'wdth' && axis.default !== 100) return 'widthAxis';
    if (
      (axis.tag === 'slnt' || axis.tag === 'ital') &&
      (request.style === 'italic' || axis.default !== 0)
    )
      return 'slantAxis';
  }
  return null;
}

/** A one-sentence diagnostic for a {@link BrowserMeasuredFaceReason}, with no document text. */
export function browserMeasuredFaceDiagnostic(reason: BrowserMeasuredFaceReason): string {
  switch (reason) {
    case 'aatShaping':
      return 'The face keeps its shaping rules only in morx, kerx, or trak tables, which the shaper does not apply; the browser measures it.';
    case 'opticalSizeAxis':
      return 'The face has an optical size (opsz) axis that the browser sets from the painted size; the browser measures it.';
    case 'widthAxis':
      return 'The face has a width (wdth) axis whose default is not normal width; the browser measures it.';
    case 'slantAxis':
      return 'The face has a slant (slnt or ital) axis that the browser sets from the font style; the browser measures it.';
  }
}
