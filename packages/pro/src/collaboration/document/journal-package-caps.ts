/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The part and relationship caps of a room, held for the state a whole journal leaves.
 *
 * `validateEffect` compares one effect with the counts from before the journal. A journal
 * that adds many parts, as a replacement of the document, passed each of its effects against
 * the same small count, and wrote shared state over the cap. Every replica then failed with
 * `too-many-parts` and the room could not be joined again.
 *
 * This counter keeps a running count of the parts and relationships that the journal adds and
 * removes, so the journal is refused before anything is written. It reads the registry counts
 * only when the journal has a part or relationship effect, so a typing journal pays nothing.
 */
import { isNodeMap } from './schema.ts';
import type { DocumentRegistry } from './registry.ts';
import { relationshipKey } from './relationship-store.ts';
import type { SharedEffect } from './shared-effect.ts';

export type PackageCapRefusal = {
  readonly ok: false;
  readonly code: 'too-many-parts' | 'too-many-relationships';
  readonly detail: string;
};

export class JournalPackageCaps {
  private parts = -1;
  private relationships = -1;
  /** Whether a part this journal touched exists after the effects so far. */
  private readonly partPresent = new Map<string, boolean>();
  /** Whether a relationship key this journal touched exists after the effects so far. */
  private readonly relationshipPresent = new Map<string, boolean>();
  /** Entries in an owner map of an earlier build that this journal deleted. */
  private readonly legacyDeleted = new Set<string>();

  constructor(private readonly registry: DocumentRegistry) {}

  /** Count `effect`, and refuse it when the journal so far goes over a cap. */
  admit(effect: SharedEffect): PackageCapRefusal | null {
    switch (effect.kind) {
      case 'putXmlPart':
        if (!this.hasPart(effect.name)) this.parts = this.partCount() + 1;
        this.partPresent.set(effect.name, true);
        return this.parts > this.registry.limits.maxParts
          ? { ok: false, code: 'too-many-parts', detail: `parts=${this.parts}` }
          : null;
      case 'deleteXmlPart':
        if (this.hasPart(effect.name)) this.parts = this.partCount() - 1;
        this.partPresent.set(effect.name, false);
        return null;
      case 'putRelationship': {
        const key = relationshipKey(effect.owner, effect.record.id);
        if (!this.hasRelationship(key)) this.relationships = this.relationshipCount() + 1;
        this.relationshipPresent.set(key, true);
        return this.relationships > this.registry.limits.maxRelationships
          ? {
              ok: false,
              code: 'too-many-relationships',
              detail: `relationships=${this.relationships}`,
            }
          : null;
      }
      case 'deleteRelationship': {
        // `DocumentRegistry.deleteRelationship` removes the keyed entry and the entry in an
        // owner map of an earlier build. Each one counts as a relationship.
        const key = relationshipKey(effect.owner, effect.relationshipId);
        if (this.hasRelationship(key)) this.relationships = this.relationshipCount() - 1;
        this.relationshipPresent.set(key, false);
        if (!this.legacyDeleted.has(key) && this.hasLegacy(effect.owner, effect.relationshipId)) {
          this.legacyDeleted.add(key);
          this.relationships = this.relationshipCount() - 1;
        }
        return null;
      }
      default:
        return null;
    }
  }

  private partCount(): number {
    if (this.parts < 0) this.parts = this.registry.partCount();
    return this.parts;
  }

  private relationshipCount(): number {
    if (this.relationships < 0) this.relationships = this.registry.relationshipCount();
    return this.relationships;
  }

  private hasPart(name: string): boolean {
    return this.partPresent.get(name) ?? this.registry.schema.parts.has(name);
  }

  private hasRelationship(key: string): boolean {
    return this.relationshipPresent.get(key) ?? this.registry.schema.relationships.has(key);
  }

  private hasLegacy(owner: string, relationshipId: string): boolean {
    const holder = this.registry.schema.relationships.get(owner);
    return isNodeMap(holder) && holder.has(relationshipId);
  }
}
