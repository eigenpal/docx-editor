// The intrinsic size of an SVG picture, read from its root element without rendering it.

import type { ImageResourceLimits } from '../runtime/limits.ts';
import type { ValidatedRasterHeader } from './image-resources.ts';

/** Maximum prefix inspected for the SVG root element's sizing attributes. */
export const MAX_SVG_ROOT_SCAN_BYTES = 8192;
/** CSS default size of a replaced element with no intrinsic dimensions. */
const DEFAULT_SVG_INTRINSIC_WIDTH = 300;
const DEFAULT_SVG_INTRINSIC_HEIGHT = 150;

/**
 * CSS absolute length units, in CSS pixels. Percentages are not intrinsic and are refused.
 *
 * A Map, not an object literal. Unlike the content-type lookup above, this key IS reachable
 * from file content — it is the unit suffix of an embedded SVG's root `width`/`height`, so
 * `width="1constructor"` indexed the literal to `Object` and sailed past the
 * `scale === undefined` guard.
 *
 * No input changes its answer either way, and that is worth stating rather than implying a
 * fix that is not one: every member of `Object.prototype` is a function or an object, so
 * `number * scale` is always `NaN` and the finiteness check below already returns null. The
 * Map removes a read that only luck made safe, so a later edit to that check cannot turn it
 * into a live defect.
 */
const CSS_ABSOLUTE_UNIT_PX: ReadonlyMap<string, number> = new Map([
  ['', 1],
  ['px', 1],
  ['pt', 96 / 72],
  ['pc', 16],
  ['in', 96],
  ['cm', 96 / 2.54],
  ['mm', 96 / 25.4],
  ['q', 96 / 101.6],
]);

/** A CSS absolute length in px, or null for a percentage, a bad unit, or a non-number. */
function parseCssAbsoluteLength(raw: string): number | null {
  const value = raw.trim();
  if (value === '') return null;
  const number = Number.parseFloat(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  let index = 0;
  // parseFloat consumed a leading numeric run; step past exactly that run to find the unit.
  if (value[index] === '+' || value[index] === '-') index += 1;
  while (index < value.length && value[index]! >= '0' && value[index]! <= '9') index += 1;
  if (value[index] === '.') {
    index += 1;
    while (index < value.length && value[index]! >= '0' && value[index]! <= '9') index += 1;
  }
  if (value[index] === 'e' || value[index] === 'E') {
    let scan = index + 1;
    if (value[scan] === '+' || value[scan] === '-') scan += 1;
    let digits = 0;
    while (scan < value.length && value[scan]! >= '0' && value[scan]! <= '9') {
      scan += 1;
      digits += 1;
    }
    if (digits > 0) index = scan;
  }
  const scale = CSS_ABSOLUTE_UNIT_PX.get(value.slice(index).trim().toLowerCase());
  if (scale === undefined) return null;
  const px = number * scale;
  return Number.isFinite(px) && px > 0 ? px : null;
}

/** `viewBox` width/height, or null when the list is not four finite numbers with positive extent. */
function parseSvgViewBox(raw: string): Readonly<{ width: number; height: number }> | null {
  const parts: number[] = [];
  let token = '';
  for (const char of `${raw} `) {
    if (char === ' ' || char === ',' || char === '\t' || char === '\n' || char === '\r') {
      if (token !== '') {
        parts.push(Number.parseFloat(token));
        token = '';
        if (parts.length > 4) return null;
      }
      continue;
    }
    token += char;
    if (token.length > 64) return null;
  }
  if (parts.length !== 4 || !parts.every((part) => Number.isFinite(part))) return null;
  const [, , width, height] = parts as [number, number, number, number];
  return width > 0 && height > 0 ? Object.freeze({ width, height }) : null;
}

/**
 * Sizing attributes off the root `<svg>` element, read by a bounded character scan rather
 * than a full XML parse — the bytes are attacker-controlled and only three attributes matter.
 */
function readSvgRootSizingAttributes(
  bytes: Uint8Array
): Readonly<{ width: string; height: string; viewBox: string }> | null {
  const prefix = bytes.subarray(0, Math.min(bytes.length, MAX_SVG_ROOT_SCAN_BYTES));
  const text = new TextDecoder('utf-8', { fatal: false }).decode(prefix);
  const rootStart = text.indexOf('<svg');
  if (rootStart === -1) return null;
  let index = rootStart + 4;
  const attributes: Record<string, string> = { width: '', height: '', viewBox: '' };
  while (index < text.length) {
    const char = text[index]!;
    if (char === '>' || char === '/') break;
    if (char === ' ' || char === '\t' || char === '\n' || char === '\r') {
      index += 1;
      continue;
    }
    let name = '';
    while (index < text.length && !' \t\n\r=>/'.includes(text[index]!)) {
      name += text[index]!;
      index += 1;
    }
    while (index < text.length && ' \t\n\r'.includes(text[index]!)) index += 1;
    if (text[index] !== '=') continue;
    index += 1;
    while (index < text.length && ' \t\n\r'.includes(text[index]!)) index += 1;
    const quote = text[index];
    let value = '';
    if (quote === '"' || quote === "'") {
      index += 1;
      while (index < text.length && text[index] !== quote) {
        value += text[index]!;
        index += 1;
      }
      // An unterminated quote means the root element ran past the scan window.
      if (index >= text.length) return null;
      index += 1;
    } else {
      while (index < text.length && !' \t\n\r>/'.includes(text[index]!)) {
        value += text[index]!;
        index += 1;
      }
    }
    if (name in attributes) attributes[name] = value;
  }
  // Running out of text before the root tag closed means the scan window was too small.
  if (index >= text.length) return null;
  return Object.freeze(attributes as { width: string; height: string; viewBox: string });
}

/**
 * Intrinsic size of an SVG, resolved the way a browser sizes one: absolute `width`/`height`
 * first, then `viewBox` for the missing axis or ratio, then the CSS 300x150 default.
 *
 * This is metadata for insert and reset-to-natural-size only. Layout uses the authored
 * `wp:extent` and the browser rasterizes into that box, so nothing here sizes an allocation
 * and an out-of-range value is clamped rather than refused.
 */
export function resolveSvgIntrinsicSize(
  bytes: Uint8Array,
  limits: ImageResourceLimits
): ValidatedRasterHeader | null {
  const attributes = readSvgRootSizingAttributes(bytes);
  if (attributes === null) return null;
  const width = parseCssAbsoluteLength(attributes.width);
  const height = parseCssAbsoluteLength(attributes.height);
  const viewBox = parseSvgViewBox(attributes.viewBox);

  let pixelWidth: number;
  let pixelHeight: number;
  if (width !== null && height !== null) {
    pixelWidth = width;
    pixelHeight = height;
  } else if (viewBox !== null) {
    const ratio = viewBox.width / viewBox.height;
    if (width !== null) {
      pixelWidth = width;
      pixelHeight = width / ratio;
    } else if (height !== null) {
      pixelWidth = height * ratio;
      pixelHeight = height;
    } else {
      pixelWidth = viewBox.width;
      pixelHeight = viewBox.height;
    }
  } else {
    pixelWidth = width ?? DEFAULT_SVG_INTRINSIC_WIDTH;
    pixelHeight = height ?? DEFAULT_SVG_INTRINSIC_HEIGHT;
  }

  const clamp = (value: number): number =>
    Math.min(Math.max(Math.round(value), 1), limits.maxDimension);
  return { pixelWidth: clamp(pixelWidth), pixelHeight: clamp(pixelHeight) };
}
