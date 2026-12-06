// The `limits` option of `createDocxEditor`: package-reader budgets a host sets for every load.
//
// The values come from host code, not from a file, but a wrong one must never turn a cap off:
// `NaN`, `Infinity`, zero, a negative, or a fraction would weaken or disable the bounded read. So
// the option is checked once, when the editor is created, and refused with a `TypeError` that
// names the field. The engine ceilings on XML bytes and elements still apply to valid values.

import type { OoxmlPackageLimits } from '../store/package/ooxml-package.ts';

function positiveInteger(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function positiveFinite(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The dotted path of the first invalid field of `limits`, or null when every field is valid.
 * Counts and byte sizes must be positive safe integers, and `zip.maxRatio` a positive finite
 * number. A `zip` or `xml` object must carry its required fields.
 */
export function packageLimitsProblem(limits: unknown): string | null {
  if (limits === undefined) return null;
  if (!isRecord(limits)) return 'limits';
  for (const key of ['maxXmlParts', 'maxRelationships'] as const) {
    if (limits[key] !== undefined && !positiveInteger(limits[key])) return key;
  }
  const { zip, xml } = limits;
  if (zip !== undefined) {
    if (!isRecord(zip)) return 'zip';
    if (!positiveInteger(zip.maxEntries)) return 'zip.maxEntries';
    if (!positiveInteger(zip.maxTotalBytes)) return 'zip.maxTotalBytes';
    if (zip.maxRatio !== undefined && !positiveFinite(zip.maxRatio)) return 'zip.maxRatio';
  }
  if (xml !== undefined) {
    if (!isRecord(xml)) return 'xml';
    if (!positiveInteger(xml.maxBytes)) return 'xml.maxBytes';
    if (xml.maxElements !== undefined && !positiveInteger(xml.maxElements)) {
      return 'xml.maxElements';
    }
  }
  return null;
}

/**
 * `limits` as the editor keeps it, or a `TypeError` that names the invalid field. A frozen copy,
 * so a host that mutates its object after creation cannot change the budgets of a later load.
 */
export function checkedPackageLimits(limits: unknown): OoxmlPackageLimits | undefined {
  const problem = packageLimitsProblem(limits);
  if (problem !== null) throw new TypeError(`Invalid limits: ${problem}`);
  if (limits === undefined) return undefined;
  const source = limits as OoxmlPackageLimits;
  const { zip, xml } = source;
  // Only the known fields: the copy carries nothing else the host object holds.
  return Object.freeze({
    ...(zip === undefined
      ? {}
      : {
          zip: Object.freeze({
            maxEntries: zip.maxEntries,
            maxTotalBytes: zip.maxTotalBytes,
            ...(zip.maxRatio === undefined ? {} : { maxRatio: zip.maxRatio }),
          }),
        }),
    ...(xml === undefined
      ? {}
      : {
          xml: Object.freeze({
            maxBytes: xml.maxBytes,
            ...(xml.maxElements === undefined ? {} : { maxElements: xml.maxElements }),
          }),
        }),
    ...(source.maxXmlParts === undefined ? {} : { maxXmlParts: source.maxXmlParts }),
    ...(source.maxRelationships === undefined ? {} : { maxRelationships: source.maxRelationships }),
  });
}
