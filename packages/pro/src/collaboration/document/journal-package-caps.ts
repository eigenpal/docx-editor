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
 * removes. The journal is refused before anything is written when the state that it leaves is
 * over a cap. A count in the middle of the journal does not refuse it: a replacement can add
 * its parts before it removes the parts that it replaces, and a room never shows that state.
 * The counter reads the registry counts only when the journal has a part or relationship
 * effect, so a typing journal pays nothing.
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
  /** The counts from before the journal, set when the journal first reads them. */
  private partsBefore = -1;
  private relationshipsBefore = -1;
  /** Whether a part this journal touched exists after the effects so far. */
  private readonly partPresent = new Map<string, boolean>();
  /** Whether a relationship key this journal touched exists after the effects so far. */
  private readonly relationshipPresent = new Map<string, boolean>();
  /** Entries in an owner map of an earlier build that this journal deleted. */
  private readonly legacyDeleted = new Set<string>();

  constructor(private readonly registry: DocumentRegistry) {}

  /** Count what `effect` adds to or removes from the parts and relationships. */
  count(effect: SharedEffect): void {
    switch (effect.kind) {
      case 'putXmlPart':
        if (!this.hasPart(effect.name)) this.parts = this.partCount() + 1;
        this.partPresent.set(effect.name, true);
        return;
      case 'deleteXmlPart':
        if (this.hasPart(effect.name)) this.parts = this.partCount() - 1;
        this.partPresent.set(effect.name, false);
        return;
      case 'putRelationship': {
        const key = relationshipKey(effect.owner, effect.record.id);
        if (!this.hasRelationship(key)) this.relationships = this.relationshipCount() + 1;
        this.relationshipPresent.set(key, true);
        return;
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
        return;
      }
      default:
    }
  }

  /**
   * The refusal for the state that the counted effects leave, or null. A journal that adds
   * nothing in total is not refused, so a journal can always remove parts or relationships.
   */
  refusal(): PackageCapRefusal | null {
    if (this.parts > this.registry.limits.maxParts && this.parts > this.partsBefore) {
      return { ok: false, code: 'too-many-parts', detail: `parts=${this.parts}` };
    }
    if (
      this.relationships > this.registry.limits.maxRelationships &&
      this.relationships > this.relationshipsBefore
    ) {
      return {
        ok: false,
        code: 'too-many-relationships',
        detail: `relationships=${this.relationships}`,
      };
    }
    return null;
  }

  private partCount(): number {
    if (this.parts < 0) this.parts = this.partsBefore = this.registry.partCount();
    return this.parts;
  }

  private relationshipCount(): number {
    if (this.relationships < 0) {
      this.relationships = this.relationshipsBefore = this.registry.relationshipCount();
    }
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
