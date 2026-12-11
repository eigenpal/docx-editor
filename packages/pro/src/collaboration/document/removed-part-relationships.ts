/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Relationships of a part that the room removed are not shown.
 *
 * A part's relationships (`Relationship`, ECMA-376 Part 2 §6.5.3.4) are stored in the part
 * Relationships part whose name is built from the source part's name (§6.5.2.3), so they
 * exist only with that part. The removal of a part journals the deletion of each relationship
 * it owns (`withoutPart`). A participant can add a relationship to the part at the same time,
 * as an edit of a header (`hdr`, Part 1 §17.10.4) that another participant removes. The
 * removal cannot name that relationship, so every replica kept it, and a saved copy held a
 * Relationships part for a part that is gone.
 *
 * The parts map keeps an entry for a removed part as a deleted Yjs item, with its ID and its
 * deleted flag, also on a replica that joins from saved room state. So every replica reads
 * alike which owners the room removed. While such an owner has no live part, and the view
 * shows no part under its name, its
 * relationships are not shown, and neither is its Relationships part, which a participant can
 * add with the first relationship at the same time as the removal.
 *
 * An undo that puts the part back shows the relationships again, with the edit of the
 * participant who added them: Yjs restores the part's entry, so the write below does not run.
 * A new part that takes the removed part's name, as a new header, starts without them: its
 * author deletes them when it adds the part (`forgetRelationshipsOfRemovedPart`). A
 * Relationships part that the loaded file held without its part has no removed entry, so it
 * stays as the file had it.
 */
import type { OoxmlPart } from '@docx-editor.dev/core/store';
import { relsOwnerOf } from './materialize-rels.ts';
import type { DocumentRegistry } from './registry.ts';
import type { EncodedRelationship, PackageSchema } from './schema.ts';
import { mapEntry } from './yjs-items.ts';

/** Whether the room removed the part `name`, and holds no live part under that name now. */
export function partRemovedFromRoom(schema: PackageSchema, name: string): boolean {
  if (name === '/' || schema.parts.has(name) || schema.binaries.has(name)) return false;
  return mapEntry(schema.parts, name)?.deleted === true;
}

/**
 * The owners of `records` that the room removed, in record order, each once. Most rooms have
 * none, so a caller that finds none filters nothing.
 */
export function removedOwners(
  schema: PackageSchema,
  records: readonly EncodedRelationship[]
): readonly string[] {
  const seen = new Set<string>();
  const owners: string[] = [];
  for (const record of records) {
    if (seen.has(record.ownerPart)) continue;
    seen.add(record.ownerPart);
    if (partRemovedFromRoom(schema, record.ownerPart)) owners.push(record.ownerPart);
  }
  return owners;
}

/**
 * Take each Relationships part of a part the room removed out of `parts` and `cache`. Its
 * relationships are not shown, so it would save empty for a part that is gone. A part the view
 * still shows from its root, as a rescued part (`materialize-rescued-parts.ts`), keeps it.
 */
export function dropRelsOfRemovedParts(
  schema: PackageSchema,
  parts: Map<string, OoxmlPart>,
  cache: Map<string, OoxmlPart>
): void {
  for (const name of [...parts.keys()]) {
    const owner = relsOwnerOf(name);
    if (owner === null || parts.has(owner) || !partRemovedFromRoom(schema, owner)) continue;
    parts.delete(name);
    cache.delete(name);
  }
}

/**
 * Before a new part takes the name `name` of a part the room removed, delete the relationships
 * that still name it as their owner, so the new part does not show them.
 */
export function forgetRelationshipsOfRemovedPart(registry: DocumentRegistry, name: string): void {
  if (!partRemovedFromRoom(registry.schema, name)) return;
  for (const record of registry.relationships())
    if (record.ownerPart === name) registry.deleteRelationship(name, record.id);
}
