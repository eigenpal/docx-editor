// Relationship/@Target (CT_Relationship, ECMA-376 Part 2 §6.5.3.4) must name a part
// for an internal relationship. A document can arrive without that part. Do not block
// unrelated edits or remote updates. Compare the complete relationship identity against
// the previous package, so reusing a missing target does not authorize a new relationship.

import { WML_NAMESPACE_URI } from './ooxml-shared.ts';
import { relsOwnerOf } from './package-part-case.ts';
import { resolveContentType } from './content-types.ts';
import type { OoxmlPackage } from './ooxml-package.ts';
import type { RelationshipRecord } from './relationships.ts';
import { normalizePartName, partNameKey, resolveInternalTarget } from './opc-names.ts';

function key(owner: string, record: RelationshipRecord, target: string): string {
  return JSON.stringify([
    owner,
    record.id,
    record.type,
    record.rawTarget,
    record.targetMode,
    target,
  ]);
}

// Unlinking a section clones the header or footer with its original relationship ids.
// Only a new story of the same kind can inherit those relationships.
function storyType(pkg: OoxmlPackage, owner: string): string | undefined {
  const part = pkg.parts.get(owner);
  if (part?.root.namespaceUri !== WML_NAMESPACE_URI) return;
  const kind =
    part.root.localName === 'hdr' ? 'header' : part.root.localName === 'ftr' ? 'footer' : null;
  if (!kind) return;
  // A replayed XML tree can have a generic content type. Use the package
  // override for w:hdr and w:ftr (CT_HdrFtr, ECMA-376 §§17.10.4, 17.10.3).
  const resolved = resolveContentType(pkg.contentTypes, owner);
  // Part 1 §§11.3.9 and 11.3.6 require both the namespace and media type.
  const expected =
    'application/vnd.openxmlformats-officedocument.wordprocessingml.' + kind + '+xml';
  return resolved.ok && resolved.contentType === expected ? kind : undefined;
}

// A second relationship may spell an existing name differently (§6.2.2.3).
// Only build this index if the direct lookup fails.
function storedPartKeys(pkg: OoxmlPackage): Set<string> {
  const keys = new Set<string>();
  for (const map of [pkg.parts, pkg.partBytes]) {
    for (const name of map.keys()) {
      const normalized = normalizePartName(name);
      if (normalized.ok) keys.add(partNameKey(normalized.partName));
    }
  }
  return keys;
}

// Unlink copies the missing references of ONE source story. Compare the
// complete set independently of record order, including original ids.
function storyKey(
  pkg: OoxmlPackage,
  owner: string,
  stored: ReadonlySet<string>
): string | undefined {
  const type = storyType(pkg, owner);
  if (!type) return;
  const missing: string[] = [];
  for (const record of pkg.relationships.get(owner) ?? []) {
    if (record.targetMode !== 'Internal') continue;
    if (record.ownerPart !== owner) return;
    const target = resolveInternalTarget(owner, record.rawTarget);
    if (target.ok && !stored.has(partNameKey(target.partName)))
      missing.push(key(type, record, target.partName));
  }
  return missing.length ? JSON.stringify(missing.sort()) : undefined;
}

/** Build the index only after finding a dangling relationship in the candidate package. */
export function inheritedRelationshipCheck(
  before: OoxmlPackage,
  next: OoxmlPackage,
  allowStoryClone: boolean
) {
  const original = new Set<string>();
  const stored = storedPartKeys(before);
  const nextParts = storedPartKeys(next);
  for (const [owner, records] of before.relationships) {
    for (const record of records) {
      if (record.targetMode !== 'Internal' || record.ownerPart !== owner) continue;
      const target = resolveInternalTarget(owner, record.rawTarget);
      if (target.ok && !stored.has(partNameKey(target.partName)))
        original.add(key(owner, record, target.partName));
    }
  }
  let stories: Set<string> | undefined;
  const clones = new Map<string, boolean>();
  return (owner: string, record: RelationshipRecord, target: string): boolean => {
    // A part with two spellings is present (§6.2.2.3), even if an
    // exact-name reader cannot copy it. Keep the normal refusal in that case.
    if (owner !== record.ownerPart || nextParts.has(partNameKey(target))) return false;
    if (original.has(key(owner, record, target))) return true;
    if (!allowStoryClone || stored.has(partNameKey(owner))) return false;
    const known = clones.get(owner);
    if (known !== undefined) return known;
    const candidate = storyKey(next, owner, nextParts);
    if (!stories) {
      stories = new Set();
      for (const source of before.relationships.keys()) {
        const signature = storyKey(before, source, stored);
        if (signature) stories.add(signature);
      }
    }
    const match = candidate !== undefined && stories.has(candidate);
    clones.set(owner, match);
    return match;
  };
}

/** An unresolved internal reference has no media to collect. Keep it in the package so
 * all participants, including later arrivals, can validate an undo from the same state. */
export function missingInternalTarget(pkg: OoxmlPackage, record: RelationshipRecord): boolean {
  if (record.targetMode !== 'Internal') return false;
  const target = resolveInternalTarget(record.ownerPart, record.rawTarget);
  // Keep an unresolved spelling too. Removing it would bypass the commit
  // check when Cut could not read the drawing under that spelling.
  return target.ok && !pkg.parts.has(target.partName) && !pkg.partBytes.has(target.partName);
}

// A new part must not supply unrelated content to a missing Relationship/@Target
// (CT_Relationship, ECMA-376 Part 2 §6.5.3.4). Compare all owners using the
// ASCII case-insensitive part name rule (§6.2.2.3), including header images.
export function reservedTargetCheck(pkg: OoxmlPackage): (name: string) => boolean {
  const names = storedPartKeys(pkg);
  // Even an empty Relationships part (CT_Relationships, §6.5.3.3)
  // reserves its owner. A new story may write its own relationships.
  for (const name of names) {
    const owner = relsOwnerOf(name);
    if (owner) names.add(owner);
  }
  const reserveTargets = (records: readonly RelationshipRecord[]): void => {
    for (const record of records) {
      if (record.targetMode !== 'Internal') continue;
      const target = resolveInternalTarget(record.ownerPart, record.rawTarget);
      if (target.ok) names.add(partNameKey(target.partName));
    }
  };
  for (const [owner, records] of pkg.relationships) {
    names.add(partNameKey(owner));
    reserveTargets(records);
  }
  // A hidden file keeps its name: a redo shows it again.
  reserveTargets(pkg.hiddenRelationships ?? []);
  return (name) => names.has(partNameKey(name));
}
