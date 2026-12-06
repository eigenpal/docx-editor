// Shared bounded scalar and direct-child readers for DrawingML geometry.
import { isElement } from './drawing-projection-walk.ts';
import type { OoxmlElement, OoxmlNode } from './ooxml-tree.ts';

export const MAX_EMU = 2 ** 31 - 1;

/** @internal */
export function parseEmu(value: string | undefined, clamp = true): number | null {
  if (value === undefined || !/^-?\d{1,15}$/.test(value)) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  if (!clamp) return parsed;
  if (parsed < 0) return 0;
  if (parsed > MAX_EMU) return MAX_EMU;
  return parsed;
}

/**
 * A non-negative size in EMU; `fallback` when the value is absent or not a number; null when
 * it is negative. The clamped `parseEmu` read turns a negative value into 0, which would admit
 * an invalid size as a zero-width line, so the sign is checked first.
 */
export function readSize(raw: string | undefined, fallback: number | null): number | null {
  const signed = parseEmu(raw, false);
  if (signed === null) return fallback;
  return signed < 0 ? null : Math.min(signed, MAX_EMU);
}

/** `xsd:int` bounds, which the integer spelling of a DrawingML percentage stays within. */
const XSD_INT_MAX = 2_147_483_647;
const XSD_INT_MIN = -2_147_483_648;

/**
 * A DrawingML percentage (`ST_Percentage`, `ST_PositivePercentage`, `ST_FixedPercentage`,
 * `ST_PositiveFixedPercentage`; ECMA-376 Part 1, 20.1.10.40, 22.9.2.9, 22.9.2.3) in 1000ths of a
 * percent, or null when the value has neither spelling.
 *
 * Strict (Part 1) spells these types only as the percentage literal, `-?[0-9]+(\.[0-9]+)?%`, so
 * `12.5%` reads as 12500. Transitional (Part 4, Annex A) also allows the `xsd:int` in 1000ths
 * of a percent. Range checks stay with each caller. Both patterns are anchored and bounded.
 *
 * @internal
 */
export function parseDrawingPercentage(value: string | undefined): number | null {
  if (value === undefined) return null;
  if (/^[+-]?\d{1,10}$/.test(value)) {
    const parsed = Number(value);
    return parsed > XSD_INT_MAX || parsed < XSD_INT_MIN ? null : parsed;
  }
  if (/^-?\d{1,7}(?:\.\d{1,10})?%$/.test(value)) {
    return Math.round(Number(value.slice(0, -1)) * 1000);
  }
  return null;
}

/** An `a:srcRect` edge (`ST_Percentage`) as a 0..1 crop fraction; negatives read as 0. */
export function parseCropPercent(value: string | undefined): number {
  const parsed = parseDrawingPercentage(value);
  if (parsed === null || parsed <= 0) return 0;
  return Math.min(parsed / 100_000, 1);
}

/** @internal */
export function findDirectChild(
  nodes: readonly OoxmlNode[],
  options: {
    readonly typedKind?: string;
    readonly namespaceUri?: string;
    readonly localName?: string;
  }
): OoxmlElement | null {
  for (const node of nodes) {
    if (!isElement(node)) continue;
    if (options.typedKind !== undefined && node.kind === options.typedKind) return node;
    if (
      options.namespaceUri !== undefined &&
      options.localName !== undefined &&
      node.kind === 'generic' &&
      node.namespaceUri === options.namespaceUri &&
      node.localName === options.localName
    ) {
      return node;
    }
  }
  return null;
}
