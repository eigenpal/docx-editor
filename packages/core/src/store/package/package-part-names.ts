// The part names a package can be written under.

import { normalizePartName, partNameKey } from './opc-names.ts';
import type { OoxmlPackage } from './ooxml-package.ts';

/**
 * The first part, tree or bytes, whose name `writeZip` refuses, or null.
 *
 * A part name is unsafe when it leaves the package or breaks the part name rules (ECMA-376
 * Part 2, 6.2.2.2), and two names that differ only in ASCII letter case name one part
 * (6.2.2.3). A file cannot hold either. A package that a collaboration peer built can.
 */
export function unwritablePartName(pkg: OoxmlPackage): string | null {
  const written = new Map<string, string>();
  for (const names of [pkg.parts.keys(), pkg.partBytes.keys()]) {
    for (const name of names) {
      const normalized = normalizePartName(name);
      if (!normalized.ok) return name;
      const key = partNameKey(normalized.partName);
      const other = written.get(key);
      if (other !== undefined && other !== name) return name;
      written.set(key, name);
    }
  }
  return null;
}
