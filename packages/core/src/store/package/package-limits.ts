// The one rule for host-set package-reader budgets, and their merge with the engine defaults.
//
// Hosts set budgets through `createDocxEditor({ limits })` and `createServer({ limits })`. Both
// check them with `packageLimitsProblem`, and the reader checks them again, so no host can pass
// a value that turns a cap off: `NaN`, `Infinity`, a negative, or a fraction would weaken or
// disable the bounded read. Zero is a valid budget: it refuses every package.
//
// A `zip` or `xml` object may set only the fields it changes. The others keep the engine
// defaults, so a host that raises one archive budget keeps every other archive cap.

import { DEFAULT_ZIP_LIMITS, type ZipLimits } from './zip.ts';
import { XML_HARD_MAX_BYTES, type XmlLimits } from './xml-reader.ts';

/** Budgets after the merge with the engine defaults: every archive cap is set. */
export interface ResolvedPackageLimits {
  readonly zip: ZipLimits;
  readonly xml: XmlLimits;
  readonly maxXmlParts?: number;
  readonly maxRelationships?: number;
}

function count(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function ratio(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optional(value: unknown, valid: (value: unknown) => boolean): boolean {
  return value === undefined || valid(value);
}

/**
 * The dotted path of the first invalid field of `limits`, or null when every field is valid.
 * Counts and byte sizes must be non-negative safe integers, and `zip.maxRatio` a non-negative
 * finite number. Every field is optional. `zip` and `xml` must be objects when present.
 */
export function packageLimitsProblem(limits: unknown): string | null {
  if (limits === undefined) return null;
  if (!isRecord(limits)) return 'limits';
  if (!optional(limits.maxXmlParts, count)) return 'maxXmlParts';
  if (!optional(limits.maxRelationships, count)) return 'maxRelationships';
  const { zip, xml } = limits;
  if (zip !== undefined) {
    if (!isRecord(zip)) return 'zip';
    if (!optional(zip.maxEntries, count)) return 'zip.maxEntries';
    if (!optional(zip.maxTotalBytes, count)) return 'zip.maxTotalBytes';
    if (!optional(zip.maxRatio, ratio)) return 'zip.maxRatio';
  }
  if (xml !== undefined) {
    if (!isRecord(xml)) return 'xml';
    if (!optional(xml.maxBytes, count)) return 'xml.maxBytes';
    if (!optional(xml.maxElements, count)) return 'xml.maxElements';
  }
  return null;
}

/**
 * Valid `limits` merged field by field with the engine defaults, or null when a field is
 * invalid (see {@link packageLimitsProblem}). An unset archive field takes its
 * `DEFAULT_ZIP_LIMITS` value, and an unset `xml.maxBytes` the engine ceiling.
 */
export function resolvePackageLimits(
  limits: {
    readonly zip?: Partial<ZipLimits>;
    readonly xml?: Partial<XmlLimits>;
    readonly maxXmlParts?: number;
    readonly maxRelationships?: number;
  } = {}
): ResolvedPackageLimits | null {
  if (packageLimitsProblem(limits) !== null) return null;
  const { zip, xml } = limits;
  return {
    zip: {
      maxEntries: zip?.maxEntries ?? DEFAULT_ZIP_LIMITS.maxEntries,
      maxTotalBytes: zip?.maxTotalBytes ?? DEFAULT_ZIP_LIMITS.maxTotalBytes,
      maxRatio: zip?.maxRatio ?? DEFAULT_ZIP_LIMITS.maxRatio,
    },
    xml: {
      maxBytes: xml?.maxBytes ?? XML_HARD_MAX_BYTES,
      ...(xml?.maxElements === undefined ? {} : { maxElements: xml.maxElements }),
    },
    ...(limits.maxXmlParts === undefined ? {} : { maxXmlParts: limits.maxXmlParts }),
    ...(limits.maxRelationships === undefined ? {} : { maxRelationships: limits.maxRelationships }),
  };
}
