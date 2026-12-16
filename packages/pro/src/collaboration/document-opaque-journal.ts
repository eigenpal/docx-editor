/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Local edits of parts kept as one value (`document/opaque-parts.ts`).
 *
 * No live edit writes the theme, the font table, the web settings, or the styles part with
 * effects. A whole-document replacement or a document refresh can: it compares each kept part
 * node by node, so its journal names nodes of those parts, and the room holds no records for
 * them. Such effects leave the journal, and the part is written whole instead: the journal's
 * effects on it, applied to the part as the room holds it (`document/opaque-part-edit.ts`).
 * The last writer of a part wins, which loses nothing, because no two live edits write one of
 * these parts. A part the journal adds with one of these content types is written the same
 * way; a part it deletes goes as any other part.
 */
import type {
  CanonicalPrimitiveEffect,
  CanonicalPrimitiveJournal,
  CollaborationDocumentPort,
} from '@docx-editor.dev/core/collaboration/replication';
import type { CollaborationFailure } from '@docx-editor.dev/core/collaboration';
import { partNameKey } from '@docx-editor.dev/core/store';
import type { DocumentRegistry } from './document/registry.ts';
import { editedOpaquePart } from './document/opaque-part-edit.ts';
import {
  isOpaquePartType,
  makeOpaquePartEntry,
  nodeCountOf,
  opaquePartReaderOf,
  preferLoadedXml,
  readOpaquePartEntries,
  totalNodeCount,
  type OpaquePartEntry,
} from './document/opaque-parts.ts';

/** One part to write whole: its entry fields, the effects on it, and its root after them. */
interface OpaquePartEdit {
  readonly name: string;
  readonly contentType: string;
  readonly id: string;
  readonly rootId: string | null;
  readonly base: OpaquePartEntry | null;
  readonly effects: readonly CanonicalPrimitiveEffect[];
}

/** A journal without its effects on parts kept as one value, and the parts to write whole. */
export interface OpaquePartSplit {
  readonly journal: CanonicalPrimitiveJournal;
  readonly parts: readonly OpaquePartEdit[];
}

/** The part each effect writes nodes of, by the IDs it names, or null for no such part. */
function ownership(
  effects: readonly CanonicalPrimitiveEffect[],
  partOfId: (id: string) => string | null,
  added: ReadonlyMap<string, string>
): Map<string, string> {
  const owned = new Map<string, string>();
  for (const [name, root] of added) owned.set(root, name);
  const ownerOf = (id: string) => owned.get(id) ?? partOfId(id);
  // A node a journal creates belongs to the part of the parent that lists it, which a later
  // effect can name, so the walk repeats until no new node joins a part.
  for (let grew = true; grew;) {
    grew = false;
    for (const effect of effects) {
      const parent =
        effect.kind === 'spliceChildren'
          ? effect.parentLogicalId
          : effect.kind === 'moveNode'
            ? effect.destinationParentLogicalId
            : null;
      const part = parent === null ? null : ownerOf(parent);
      if (part === null) continue;
      const children = effect.kind === 'spliceChildren' ? effect.childLogicalIds : [];
      const moved = effect.kind === 'moveNode' ? [effect.logicalId] : [];
      for (const id of [...children, ...moved]) {
        if (owned.has(id)) continue;
        owned.set(id, part);
        grew = true;
      }
    }
  }
  return owned;
}

/** The part an effect writes nodes of, or null. */
function partOfEffect(
  effect: CanonicalPrimitiveEffect,
  ownerOf: (id: string) => string | null,
  added: ReadonlyMap<string, string>
): string | null {
  switch (effect.kind) {
    case 'putNode':
      return ownerOf(effect.descriptor.logicalId);
    case 'spliceText':
    case 'setAttribute':
    case 'setNamespaceBinding':
      return ownerOf(effect.logicalId);
    case 'spliceChildren':
      return ownerOf(effect.parentLogicalId);
    case 'moveNode':
      return ownerOf(effect.destinationParentLogicalId) ?? ownerOf(effect.logicalId);
    case 'putXmlPart':
      return added.has(effect.name) ? effect.name : null;
    default:
      return null;
  }
}

/**
 * Take the effects on parts kept as one value out of a journal. Answers null when the journal
 * has none, so an ordinary edit costs one pass over its effects.
 */
export function splitOpaquePartEffects(
  registry: DocumentRegistry,
  journal: CanonicalPrimitiveJournal
): OpaquePartSplit | null {
  const { entries } = readOpaquePartEntries(registry.schema.parts, registry.limits);
  const existing = new Map<string, OpaquePartEntry>(entries.map((entry) => [entry.name, entry]));
  /** Content types this journal gives parts, which win over the room's. */
  const given = new Map<string, string>();
  for (const effect of journal.effects) {
    if (effect.kind === 'putContentTypeOverride') {
      given.set(partNameKey(effect.partName), effect.mediaType);
    }
  }
  const typeOf = (name: string): string | undefined => {
    const key = partNameKey(name);
    return given.get(key) ?? existing.get(name)?.contentType ?? registry.schema.overrides.get(key);
  };
  /** Parts this journal writes whole as a new root: name to root ID. */
  const added = new Map<string, string>();
  for (const effect of journal.effects) {
    if (effect.kind !== 'putXmlPart') continue;
    const type = typeOf(effect.name);
    if (existing.has(effect.name) || (type !== undefined && isOpaquePartType(type))) {
      added.set(effect.name, effect.rootLogicalId);
    }
  }
  if (existing.size === 0 && added.size === 0) return null;
  // Node IDs read from a part start with its name, as `readOoxmlPart` makes them.
  const partOfId = (id: string): string | null => {
    const hash = id.indexOf('#');
    const name = hash > 0 ? id.slice(0, hash) : null;
    return name !== null && existing.has(name) ? name : null;
  };
  const owned = ownership(journal.effects, partOfId, added);
  const ownerOf = (id: string) => owned.get(id) ?? partOfId(id);
  const kept: CanonicalPrimitiveEffect[] = [];
  const edits = new Map<string, CanonicalPrimitiveEffect[]>();
  for (const effect of journal.effects) {
    const part = partOfEffect(effect, ownerOf, added);
    if (part === null) {
      kept.push(effect);
      if (effect.kind === 'deleteXmlPart') edits.delete(effect.name);
      continue;
    }
    // Every node a journal creates in a part arrives as an effect, and every one belongs here.
    if (!edits.has(part)) edits.set(part, []);
    edits.get(part)!.push(effect);
  }
  if (edits.size === 0) return null;
  const parts = [...edits.keys()].sort().map((name): OpaquePartEdit => {
    const base = existing.get(name) ?? null;
    return {
      name,
      contentType: typeOf(name) ?? '',
      id: base?.id ?? name,
      rootId: added.get(name) ?? null,
      base,
      effects: edits.get(name)!,
    };
  });
  return { journal: { ...journal, effects: kept }, parts };
}

/**
 * The entries to write for `parts`: each part after its effects, read back with the bounded
 * reader. A refusal, before anything is written, when the effects do not apply to the part,
 * the result does not read, is longer than one shared text, has a content type not kept as
 * one value, or makes more nodes than `maxNodes` allows.
 */
export function opaquePartWrites(
  port: CollaborationDocumentPort | null,
  registry: DocumentRegistry,
  parts: OpaquePartSplit['parts']
): { readonly ok: true; readonly entries: readonly OpaquePartEntry[] } | CollaborationFailure {
  const reader = opaquePartReaderOf(registry);
  const { limits } = registry;
  const entries: OpaquePartEntry[] = [];
  let nodes = totalNodeCount(registry);
  for (const part of parts) {
    if (!isOpaquePartType(part.contentType)) {
      return Object.freeze({ code: 'invalid-string' as const, detail: part.name });
    }
    const base = part.base ? reader.partOf(part.base, limits.maxNodes) : null;
    if (part.base && (base === null || base === 'over-budget')) {
      return Object.freeze({ code: 'unknown-logical-id' as const, detail: part.name });
    }
    const before = base && base !== 'over-budget' ? base : null;
    const rootId = part.rootId ?? before?.part.root.id;
    if (rootId === undefined) {
      return Object.freeze({ code: 'unknown-logical-id' as const, detail: part.name });
    }
    const edited = editedOpaquePart(part, before?.part ?? null, rootId, part.effects, limits);
    if (!edited.ok) {
      return Object.freeze({
        code: edited.code,
        ...(edited.detail !== undefined ? { detail: edited.detail } : {}),
      });
    }
    nodes += nodeCountOf(edited.part) - (before?.nodes ?? 0);
    if (nodes > limits.maxNodes) return Object.freeze({ code: 'too-many-nodes' as const });
    const loaded = port?.binaryPart(part.name) ?? null;
    entries.push({
      name: part.name,
      id: part.id,
      contentType: part.contentType,
      xml: preferLoadedXml(edited.part, edited.xml, loaded, limits),
    });
  }
  return { ok: true, entries };
}

/** Write each entry whole. Runs inside the transaction that applies the rest of the journal. */
export function writeOpaqueParts(
  registry: DocumentRegistry,
  entries: readonly OpaquePartEntry[]
): void {
  for (const entry of entries) registry.schema.parts.set(entry.name, makeOpaquePartEntry(entry));
}

/** Separate whole-part writes before projecting the remaining paragraph edits. */
export function prepareOpaqueJournal(
  port: CollaborationDocumentPort | null,
  registry: DocumentRegistry,
  whole: CanonicalPrimitiveJournal
) {
  const split = splitOpaquePartEffects(registry, whole);
  const opaque = split ? opaquePartWrites(port, registry, split.parts) : null;
  if (opaque && !('ok' in opaque)) return opaque;
  return { translated: split?.journal ?? whole, opaque };
}
