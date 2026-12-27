// Point reads of a package's relationships by owner part and id.
//
// The `Id` of a `Relationship` (CT_Relationship, ECMA-376 Part 2, 6.5.3.4) is unique only within
// its Relationships part, and each owner has its own. So every read takes the owner and the id.
//
// A package edit replaces a relationship list and never changes one in place. An index therefore
// belongs to one list, and an edited package starts without one.

import type { OoxmlExternalTarget, OoxmlPackage } from './ooxml-package.ts';
import type { RelationshipRecord } from './relationships.ts';

/** A list this short is always scanned. */
const SCANNED_LENGTH = 16;
/**
 * The entries that one generation of indexes holds, unless a single list is longer. A package has
 * at most 50,000 relationships by default, so the indexes of one package always fit.
 */
const GENERATION_ENTRIES = 50_000;

/**
 * The index of a list, or null when the caller scans it. The first read of a list scans, so an
 * edit that replaces a long list and then reads one id builds nothing.
 *
 * The undo history can keep hundreds of replaced lists alive, so a plain weak map would keep
 * hundreds of long indexes. Two generations bound that. A full generation becomes the older one
 * and drops the one before it, and a read moves an index back to the newer one. The bound counts
 * entries and not lists, so a document with many headers keeps an index for each of them. The keys
 * are weak: no list outlives its package because of an index.
 */
function indexedFromSecondRead<Entry, Index extends object>(
  build: (list: readonly Entry[]) => Index
): (list: readonly Entry[]) => Index | null {
  // Null marks a list that was read once.
  type Generation = WeakMap<readonly Entry[], Index | null>;
  let newer: Generation = new WeakMap();
  let older: Generation = new WeakMap();
  let held = 0;
  return (list) => {
    if (list.length <= SCANNED_LENGTH) return null;
    const current = newer.get(list);
    if (current) return current;
    const known = current === undefined ? older.get(list) : current;
    const index = known ?? (known === null ? build(list) : null);
    const size = index ? list.length : 1;
    if (held > 0 && held + size > GENERATION_ENTRIES) {
      older = newer;
      newer = new WeakMap();
      held = 0;
    }
    newer.set(list, index);
    held += size;
    return index;
  };
}

/** The first external target of each owner and id. */
const externalIndexOf = indexedFromSecondRead((list: readonly OoxmlExternalTarget[]) => {
  const owners = new Map<string, Map<string, OoxmlExternalTarget>>();
  for (const entry of list) {
    let ids = owners.get(entry.ownerPart);
    if (!ids) owners.set(entry.ownerPart, (ids = new Map()));
    if (!ids.has(entry.id)) ids.set(entry.id, entry);
  }
  return owners;
});

interface RecordIndex {
  /** The first record with each id, of any target mode. */
  readonly first: ReadonlyMap<string, RelationshipRecord>;
  /** The first internal record with an id, only where the first record is external. */
  readonly internal: ReadonlyMap<string, RelationshipRecord>;
}

const recordIndexOf = indexedFromSecondRead((list: readonly RelationshipRecord[]): RecordIndex => {
  const first = new Map<string, RelationshipRecord>();
  const internal = new Map<string, RelationshipRecord>();
  for (const record of list) {
    const earlier = first.get(record.id);
    if (!earlier) first.set(record.id, record);
    else if (
      earlier.targetMode === 'External' &&
      record.targetMode !== 'External' &&
      !internal.has(record.id)
    )
      internal.set(record.id, record);
  }
  return { first, internal };
});

/** The first external target `owner` declares as `id`. The target is never fetched. */
export function externalTargetOf(
  pkg: Pick<OoxmlPackage, 'externalTargets'>,
  owner: string,
  id: string
): OoxmlExternalTarget | undefined {
  const index = externalIndexOf(pkg.externalTargets);
  if (index) return index.get(owner)?.get(id);
  return pkg.externalTargets.find((entry) => entry.ownerPart === owner && entry.id === id);
}

/** The first relationship `owner` declares as `id`, of any target mode. */
export function relationshipOf(
  pkg: Pick<OoxmlPackage, 'relationships'>,
  owner: string,
  id: string
): RelationshipRecord | undefined {
  const records = pkg.relationships.get(owner);
  if (!records) return undefined;
  const index = recordIndexOf(records);
  return index ? index.first.get(id) : records.find((record) => record.id === id);
}

/** The first internal relationship `owner` declares as `id`. */
export function internalRelationshipOf(
  pkg: OoxmlPackage,
  owner: string,
  id: string
): RelationshipRecord | undefined {
  const records = pkg.relationships.get(owner);
  if (!records) return undefined;
  const index = recordIndexOf(records);
  if (!index) return records.find((record) => record.id === id && record.targetMode !== 'External');
  const first = index.first.get(id);
  return first?.targetMode === 'External' ? index.internal.get(id) : first;
}
