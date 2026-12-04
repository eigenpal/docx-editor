// The parts a removed header or footer part owned alone.
//
// A header (`hdr`, ECMA-376 §17.10.4) or footer (`ftr`, §17.10.3) reaches its pictures, charts,
// and embedded objects through its own relationships. A chart part reaches its own embedded
// workbook, styles, and pictures in turn. When `hf-orphan-cascade.ts` removes the header or
// footer, each of these parts goes too, once no relationship in the package reaches it. A part
// the body or another header still uses stays.
//
// Each removal is journaled, so a peer removes the same records: an XML part as a part with its
// relationships and content-type override, a binary part (an embedded package or object) and a
// picture as a binary.

import { recordDeleteRelationship } from './canonical-primitive-capture.ts';
import { withoutUnreferencedImagePart } from './drawing-package-edit.ts';
import { partReferenced, withoutUnreferencedPart } from './embedded-object-package.ts';
import { withoutContentTypeOverride } from './hf-lifecycle-shell.ts';
import { normalizePartName, partNameKey, resolveInternalTarget } from './opc-names.ts';
import type { OoxmlPackage } from './ooxml-package.ts';
import { withoutPart } from './package-edit.ts';

/** Parts the walk considers at most: the owned graph of one header is small. */
const MAX_OWNED_PARTS = 256;

/** The internal targets of `owner`'s relationships, as canonical part names. */
function internalTargets(pkg: OoxmlPackage, owner: string): string[] {
  const targets: string[] = [];
  for (const record of pkg.relationships.get(owner) ?? []) {
    if (record.targetMode === 'External') continue;
    const target = resolveInternalTarget(owner, record.rawTarget);
    if (target.ok) targets.push(target.partName);
  }
  return targets;
}

/** `pkg` without the XML part `name`, its relationships, and its override; null on failure. */
function withoutXmlPart(pkg: OoxmlPackage, name: string): OoxmlPackage | null {
  const owned = pkg.relationships.get(name) ?? [];
  const untyped = withoutContentTypeOverride(pkg, name);
  if (!untyped) return null;
  // `withoutPart` records the part alone; its own relationships are journaled here.
  const removed = withoutPart(untyped, name);
  if (!removed.ok) return null;
  for (const record of owned) recordDeleteRelationship(name, record.id);
  return removed.pkg;
}

/** `pkg` without the part `name` when nothing reaches it, or `pkg` itself; null on failure. */
function withoutOwnedPart(pkg: OoxmlPackage, name: string): OoxmlPackage | null {
  if (name === pkg.mainDocumentPart || partReferenced(pkg, name)) return pkg;
  if (pkg.parts.has(name)) return withoutXmlPart(pkg, name);
  if (name.startsWith('/word/media/')) return withoutUnreferencedImagePart(pkg, name);
  // A part kept as bytes with relationships of its own stays: removing the bytes alone would
  // leave its relationships behind.
  if ((pkg.relationships.get(name) ?? []).length > 0) return pkg;
  return withoutUnreferencedPart(pkg, name);
}

/**
 * `pkg` without each part of `candidates`, and each part they reach, that no relationship
 * reaches any more. Returns `pkg` itself when nothing goes, and null when a removal failed.
 */
export function withoutUnreferencedOwnedParts(
  pkg: OoxmlPackage,
  candidates: Iterable<string>
): OoxmlPackage | null {
  const pending = new Map<string, string>();
  const seen = new Set<string>();
  const add = (name: string): void => {
    const normalized = normalizePartName(name);
    if (!normalized.ok) return;
    const key = partNameKey(normalized.partName);
    if (seen.has(key) || seen.size >= MAX_OWNED_PARTS) return;
    seen.add(key);
    pending.set(key, normalized.partName);
  };
  for (const name of candidates) add(name);
  let next = pkg;
  // Rounds until nothing more goes: a picture that a removed chart also shows is free only
  // after the chart has gone.
  for (let changed = true; changed && pending.size > 0;) {
    changed = false;
    for (const [key, name] of [...pending]) {
      const reaches = internalTargets(next, name);
      const removed = withoutOwnedPart(next, name);
      if (removed === null) return null;
      if (removed === next) continue;
      pending.delete(key);
      for (const target of reaches) add(target);
      next = removed;
      changed = true;
    }
  }
  return next;
}
