// The `limits` option of `createDocxEditor`: package-reader budgets a host sets for every load.
//
// The values come from host code, not from a file, but a wrong one must never turn a cap off.
// The rule is the one the server host and the reader apply (`packageLimitsProblem`); this host
// refuses an invalid value with a `TypeError` that names the field, as it refuses other invalid
// options, when the editor is created. The engine ceilings on XML bytes and elements still
// apply to valid values.

import type { OoxmlPackageLimits } from '../store/package/ooxml-package.ts';
import { packageLimitsProblem } from '../store/package/package-limits.ts';

export { packageLimitsProblem };

function frozenKnown<T extends object>(source: T | undefined, keys: readonly (keyof T)[]) {
  if (source === undefined) return undefined;
  const kept: Partial<T> = {};
  for (const key of keys) if (source[key] !== undefined) kept[key] = source[key];
  return Object.freeze(kept);
}

/**
 * `limits` as the editor keeps it, or a `TypeError` that names the invalid field. A frozen copy
 * of the known fields only, so a host that mutates its object after creation cannot change the
 * budgets of a later load.
 */
export function checkedPackageLimits(limits: unknown): OoxmlPackageLimits | undefined {
  const problem = packageLimitsProblem(limits);
  if (problem !== null) throw new TypeError(`Invalid limits: ${problem}`);
  if (limits === undefined) return undefined;
  const source = limits as OoxmlPackageLimits;
  const zip = frozenKnown(source.zip, ['maxEntries', 'maxTotalBytes', 'maxRatio']);
  const xml = frozenKnown(source.xml, ['maxBytes', 'maxElements']);
  return Object.freeze({
    ...(zip === undefined ? {} : { zip }),
    ...(xml === undefined ? {} : { xml }),
    ...(source.maxXmlParts === undefined ? {} : { maxXmlParts: source.maxXmlParts }),
    ...(source.maxRelationships === undefined ? {} : { maxRelationships: source.maxRelationships }),
  });
}
