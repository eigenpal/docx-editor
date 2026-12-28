// Open a package that is already a tree, without writing and reading a DOCX file.
//
// A collaboration session builds the package of its room before an editor mounts. That package
// comes from shared state, so another participant can have written any of it, and no reader has
// checked it. This module applies the rules the reader applies to a file: part names,
// relationship targets, the main document part, and every node of every part.

import { normalizePartName } from '../package/opc-names.ts';
import {
  OFFICE_DOCUMENT_REL_TYPE,
  parsedXmlContentType,
  readPackageSteps,
  type OoxmlPackage,
  type OoxmlPackageLimits,
  type OoxmlPackageResult,
} from '../package/ooxml-package.ts';
import { unwritablePartName } from '../package/package-part-names.ts';
import { resolveRelationship } from '../package/relationships.ts';
import { withRemoteUnreadParts } from '../package/unread-parts-remote.ts';
import { validateRemoteCanonicalPackage } from './tree-package-remote.ts';

/** One verdict per package: the join checks a package, and the editor opens the same one. */
const verdicts = new WeakMap<OoxmlPackage, boolean>();

/**
 * Whether an editor can open `pkg` as it is: the reader would accept the file it writes.
 *
 * @internal
 */
export function opensAsPackage(pkg: OoxmlPackage): boolean {
  let verdict = verdicts.get(pkg);
  if (verdict === undefined) {
    verdict =
      hasMainDocument(pkg) &&
      hasReaderNames(pkg) &&
      hasReaderTargets(pkg) &&
      validateRemoteCanonicalPackage(pkg) === null;
    verdicts.set(pkg, verdict);
  }
  return verdict;
}

/** The main part is a typed `w:document` (CT_Document, ECMA-376 Part 1, 17.2.3 and 11.3.10). */
function hasMainDocument(pkg: OoxmlPackage): boolean {
  return (
    pkg.parts.get(pkg.mainDocumentPart)?.root.kind === 'document' &&
    parsedXmlContentType(pkg.mainDocumentPart, pkg.contentTypes) !== null
  );
}

/** Every part has the canonical name that the reader gives it (ECMA-376 Part 2, 6.2.2). */
function hasReaderNames(pkg: OoxmlPackage): boolean {
  for (const names of [pkg.parts.keys(), pkg.partBytes.keys()]) {
    for (const name of names) {
      const normalized = normalizePartName(name);
      if (!normalized.ok || normalized.partName !== name) return false;
    }
  }
  return true;
}

/**
 * Every internal target names a part inside the package, and the root `officeDocument`
 * relationship names the main part (ECMA-376 Part 2, 6.5; Part 1, 11.3.10).
 */
function hasReaderTargets(pkg: OoxmlPackage): boolean {
  let main: string | null = null;
  for (const [owner, records] of pkg.relationships) {
    for (const record of records) {
      const resolved = resolveRelationship(record);
      if (resolved.mode === 'External') continue;
      if (!resolved.target.ok) return false;
      if (owner === '/' && record.type === OFFICE_DOCUMENT_REL_TYPE)
        main ??= resolved.target.partName;
    }
  }
  return main === pkg.mainDocumentPart;
}

/**
 * Open `pkg` for an editor. A package that {@link opensAsPackage} refuses, or that a host opens
 * with its own limits, goes through the bounded reader, which names the refusal. Yields between
 * units of work, as `readOoxmlPackageSteps` does. Never throws.
 *
 * @internal
 */
export function* openPackageSteps(
  pkg: OoxmlPackage,
  limits?: OoxmlPackageLimits
): Generator<void, OoxmlPackageResult> {
  if (limits || !opensAsPackage(pkg)) {
    const unwritable = unwritablePartName(pkg);
    if (unwritable !== null) return { ok: false, reason: 'bad-name', detail: unwritable };
    try {
      return yield* readPackageSteps({ pkg }, limits ?? {});
    } catch {
      // The serializer refuses names and prefixes that no XML file can hold.
      return { ok: false, reason: 'parse-error' };
    }
  }
  yield;
  // Shared state holds an unread part as bytes and not the reader's list of such parts.
  const unlisted = { ...pkg, partBytes: new Map<string, Uint8Array>() };
  return { ok: true, package: withRemoteUnreadParts(pkg, unlisted) };
}
