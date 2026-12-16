// PAGEREF (ECMA-376 Part 1, 17.16.5.45) applies its own numeric format
// (Part 1, 17.16.4.2 and 17.16.4.3.1) to the target section's page number
// (pgNumType, CT_PageNumber, Part 1, 17.6.12). Keep the format on the projection.
// Two references to the same bookmark can use different formats.
import { refSpecModifiersOf, type RefFieldSpec, type RefSpecModifiers } from './field-ref-parse.ts';
import type { PageRefFieldProjection } from './field-ref.ts';

const formats = new WeakMap<PageRefFieldProjection, RefSpecModifiers['pageFormat']>();

export function withPageRefFormat(
  projection: PageRefFieldProjection,
  spec: RefFieldSpec
): PageRefFieldProjection {
  const format = refSpecModifiersOf(spec).pageFormat;
  if (format !== undefined) formats.set(projection, format);
  return projection;
}

export function pageRefFormat(projection: PageRefFieldProjection) {
  return formats.get(projection);
}

// REF and string switches (ECMA-376 Part 1, 17.16.5.51 and 17.16.4.3.2).
// Change the result only. Preserve punctuation and combining marks between letters.
export function formatRefText(text: string, style: RefSpecModifiers['textCase']): string {
  switch (style) {
    case 'UPPER':
      return text.toUpperCase();
    case 'LOWER':
      return text.toLowerCase();
    case 'FIRSTCAP':
      return text.replace(/\p{L}/u, (letter) => letter.toUpperCase());
    case 'CAPS':
      return text
        .toLowerCase()
        .replace(/(^|[^\p{L}\p{M}\p{N}])\p{L}/gu, (part) => part.toUpperCase());
    default:
      return text;
  }
}

// The scan and the projection parse the same instruction independently.
// Interned modifiers make the format comparison independent of the raw syntax.
export function sameReference(a: RefFieldSpec, b: RefFieldSpec): boolean {
  return (
    a.bookmark === b.bookmark &&
    a.numberSwitch === b.numberSwitch &&
    refSpecModifiersOf(a) === refSpecModifiersOf(b)
  );
}
