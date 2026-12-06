// Case-insensitive part names for the package reader.
//
// ECMA-376 Part 2, 6.2.2.3 (Part name equivalence and integrity in an abstract package): part
// names are equivalent by ASCII case-insensitive matching, and the names of two different parts
// shall not be equivalent. So a relationship that targets `word/document.xml` names the ZIP item
// `Word/Document.xml`, and the package Relationships part (Part 2, 6.5.2: "/_rels/.rels") can be stored
// as `_RELS/.RELS`.
//
// The rest of the engine looks parts up by exact name, from many places. The reader therefore
// gives every part ONE canonical spelling: the spelling the package's own references use. That
// is the relationship target for a related part, the name Part 2, 6.5.2 derives from the source part for
// a Relationships part, and the conventional name for the Media Types stream. A part nothing
// references keeps its stored spelling. The stored spelling of each renamed part is kept, and
// the writer saves the part under it again.
//
// `readZip` already refuses two items whose names are equivalent, before inflation, so a fold
// never merges two parts.

import { asciiFold, resolveInternalTarget } from './opc-names.ts';

/** `<dir>/_rels/<file>.rels`, in any letter case. The root Relationships part has an empty file. */
const RELS_PART_RE = /^(.*)\/_rels\/([^/]*)\.rels$/i;

/**
 * The source part a Relationships part describes, in the spelling of the Relationships part, or
 * `null` when the name is not a Relationships part name. `/_rels/.rels` describes the package, `/`.
 * ECMA-376 Part 2, 6.5.2 (Relationships part).
 */
export function relsOwnerOf(relsPartName: string): string | null {
  const match = RELS_PART_RE.exec(relsPartName);
  if (!match) return null;
  const [, dir, base] = match;
  if (base === '') return dir === '' ? '/' : null;
  return `${dir}/${base}`;
}

/** The Relationships part name Part 2, 6.5.2 derives from a source part name. */
function relsPartNameOf(owner: string): string {
  if (owner === '/') return '/_rels/.rels';
  const slash = owner.lastIndexOf('/');
  return `${owner.slice(0, slash)}/_rels/${owner.slice(slash + 1)}.rels`;
}

/** One relationship as the reader found it, before part names are canonical. */
export interface RawRelationshipTarget {
  readonly rawTarget: string;
  readonly internal: boolean;
}

/** The canonical spelling of every stored part, and the stored spelling where they differ. */
export interface CanonicalPartNames {
  /** Stored name -> canonical name, for every entry. */
  readonly canonical: ReadonlyMap<string, string>;
  /** Canonical name -> stored name, only for the parts whose spelling differs. */
  readonly stored: ReadonlyMap<string, string>;
}

/**
 * Give each stored part the spelling the package refers to it by.
 *
 * Walks the relationship graph from the package root, breadth first, in authored order. A part's
 * relative targets resolve against its canonical name, so a renamed folder carries its relative
 * targets with it. A reference in the stored spelling of a part decides its spelling. Without
 * one, the first reference decides; later references are equivalent by definition. `relsByStoredName` holds the targets of each Relationships part, by
 * the part's stored name.
 */
export function canonicalPartNames(
  entryNames: Iterable<string>,
  relsByStoredName: ReadonlyMap<string, readonly RawRelationshipTarget[]>,
  conventionalNames: readonly string[]
): CanonicalPartNames {
  const storedByKey = new Map<string, string>();
  for (const name of entryNames) storedByKey.set(asciiFold(name), name);
  const canonical = new Map<string, string>();
  const claim = (spelling: string): boolean => {
    const stored = storedByKey.get(asciiFold(spelling));
    if (stored === undefined || canonical.has(stored)) return false;
    canonical.set(stored, spelling);
    return true;
  };
  for (const name of conventionalNames) claim(name);

  // Relationships parts by the folded name of the source part they describe.
  const relsByOwnerKey = new Map<string, string>();
  for (const stored of relsByStoredName.keys()) {
    const owner = relsOwnerOf(stored);
    if (owner !== null) relsByOwnerKey.set(asciiFold(owner), stored);
  }

  // A part that one reference names in its stored spelling keeps that spelling. A second
  // reference in another letter case must not rename the part away from the first.
  for (const [relsStored, records] of relsByStoredName) {
    const owner = relsOwnerOf(relsStored);
    if (owner === null) continue;
    for (const record of records) {
      if (!record.internal) continue;
      const target = resolveInternalTarget(owner, record.rawTarget);
      if (target.ok && storedByKey.get(asciiFold(target.partName)) === target.partName) {
        claim(target.partName);
      }
    }
  }

  const visited = new Set<string>();
  const queue = ['/'];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    const ownerKey = asciiFold(next);
    if (visited.has(ownerKey)) continue;
    visited.add(ownerKey);
    const relsStored = relsByOwnerKey.get(ownerKey);
    if (relsStored === undefined) continue;
    claim(relsPartNameOf(next));
    for (const record of relsByStoredName.get(relsStored) ?? []) {
      if (!record.internal) continue;
      const target = resolveInternalTarget(next, record.rawTarget);
      if (!target.ok) continue;
      claim(target.partName);
      const stored = storedByKey.get(asciiFold(target.partName));
      if (stored !== undefined) queue.push(canonical.get(stored) ?? stored);
    }
  }

  // A Relationships part of a part nothing reached follows its source part's spelling.
  for (const [ownerKey, relsStored] of relsByOwnerKey) {
    if (visited.has(ownerKey) || canonical.has(relsStored)) continue;
    const ownerStored = storedByKey.get(ownerKey);
    if (ownerStored === undefined) continue;
    claim(relsPartNameOf(canonical.get(ownerStored) ?? ownerStored));
  }

  const stored = new Map<string, string>();
  for (const name of storedByKey.values()) {
    const spelling = canonical.get(name);
    if (spelling === undefined) canonical.set(name, name);
    else if (spelling !== name) stored.set(spelling, name);
  }
  return { canonical, stored };
}
