// Relationship/@Target (CT_Relationship, ECMA-376 Part 2 §6.5.3.4) must name a part
// for an internal relationship. A document can arrive without that part. Do not block
// unrelated edits or remote updates. Compare the complete relationship identity against
// the previous package, so reusing a missing target does not authorize a new relationship.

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
  if (!part || (part.root.localName !== 'hdr' && part.root.localName !== 'ftr')) return;
  // A replayed XML tree can have a generic content type. Use the package
  // override for w:hdr and w:ftr (CT_HdrFtr, ECMA-376 §§17.10.4, 17.10.3).
  const resolved = resolveContentType(pkg.contentTypes, owner);
  return resolved.ok ? part.root.localName + ':' + resolved.contentType : undefined;
}

/** Build the index only after finding a dangling relationship in the candidate package. */
export function inheritedRelationshipCheck(
  before: OoxmlPackage,
  next: OoxmlPackage,
  allowStoryClone: boolean
) {
  const original = new Set<string>();
  const stories = new Set<string>();
  for (const [owner, records] of before.relationships) {
    for (const record of records) {
      if (record.targetMode !== 'Internal' || record.ownerPart !== owner) continue;
      const target = resolveInternalTarget(owner, record.rawTarget);
      if (!target.ok || before.parts.has(target.partName) || before.partBytes.has(target.partName))
        continue;
      original.add(key(owner, record, target.partName));
      const type = allowStoryClone && storyType(before, owner);
      if (type) stories.add(key(type, record, target.partName));
    }
  }
  return (owner: string, record: RelationshipRecord, target: string): boolean => {
    if (owner !== record.ownerPart) return false;
    if (original.has(key(owner, record, target))) return true;
    if (!allowStoryClone || before.parts.has(owner)) return false;
    const type = storyType(next, owner);
    return type !== undefined && stories.has(key(type, record, target));
  };
}

/** An unresolved internal reference has no media to collect. Keep it in the package so
 * all participants, including later arrivals, can validate an undo from the same state. */
export function missingInternalTarget(pkg: OoxmlPackage, record: RelationshipRecord): boolean {
  if (record.targetMode !== 'Internal') return false;
  const target = resolveInternalTarget(record.ownerPart, record.rawTarget);
  return target.ok && !pkg.parts.has(target.partName) && !pkg.partBytes.has(target.partName);
}

// A new part must not supply unrelated content to a missing Relationship/@Target
// (CT_Relationship, ECMA-376 Part 2 §6.5.3.4). Compare all owners using the
// ASCII case-insensitive part name rule (§6.2.2.3), including header images.
export function reservedTargetCheck(pkg: OoxmlPackage): (name: string) => boolean {
  const names = new Set<string>();
  // An unreferenced part can still occupy the name. Include raw binary
  // entries and XML trees, and avoid adopting orphan relationships.
  for (const map of [pkg.parts, pkg.partBytes]) {
    for (const name of map.keys()) {
      const normalized = normalizePartName(name.startsWith('/') ? name : '/' + name);
      if (normalized.ok) names.add(partNameKey(normalized.partName));
    }
  }
  for (const [owner, records] of pkg.relationships) {
    names.add(partNameKey(owner));
    for (const record of records) {
      if (record.targetMode !== 'Internal') continue;
      const target = resolveInternalTarget(record.ownerPart, record.rawTarget);
      if (target.ok) names.add(partNameKey(target.partName));
    }
  }
  return (name) => names.has(partNameKey(name));
}
