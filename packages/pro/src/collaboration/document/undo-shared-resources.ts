/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The undo of a step keeps the pictures that the step brought into the document.
 *
 * Another participant can use them: a paste reuses the picture file and the style that the
 * document holds. So the undo leaves in shared state the relationship of a picture
 * (`a:blip/@r:embed`, CT_Blip, ECMA-376 Part 1 §20.1.8.13) with its file, and marks it undone.
 * It shows only while content names it (`undone-resources.ts`), so an unused one leaves the
 * document as before. A style is kept in the same way, as a record (`undoKeepsCommentContent`).
 *
 * Only a resource that the step created is kept. When the step replaced a relationship or a
 * file, its undo puts the earlier one back.
 *
 * The redo lists the content again. The participant who used the picture can delete it in the
 * meantime, and that removes the file from the document. So the redo puts back what is missing.
 */
import * as Y from 'yjs';
import { partNameKey, resolveInternalTarget } from '@docx-editor.dev/core/store';
import type { DocumentRegistry } from './registry.ts';
import { isNodeMap, NODE_UNDONE_FIELD } from './schema.ts';
import { holderItem, itemsIn } from './yjs-items.ts';

const IMAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';

type Step = { readonly insertions?: unknown; readonly deletions?: unknown } | undefined;

/** A package entry as plain data: its map, its key, and its value. */
interface Entry {
  readonly map: 'relationships' | 'binaries' | 'overrides';
  readonly key: string;
  readonly value: unknown;
}

/** The pictures an undo keeps, for the undo and for the redo after it. */
export interface KeptPictures {
  readonly entries: readonly Entry[];
}

function plain(value: unknown): unknown {
  return value instanceof Y.Map
    ? Object.fromEntries([...value].map(([k, v]) => [k, plain(v)]))
    : value;
}

function shared(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  return new Y.Map(Object.entries(value).map(([key, entry]) => [key, shared(entry)]));
}

/** The pictures that `step` created and that its undo keeps, or null for none. */
export function picturesOfStep(registry: DocumentRegistry, step: Step): KeptPictures | null {
  const { relationships, binaries, overrides } = registry.schema;
  const maps = { relationships, binaries, overrides };
  const deletions = step?.deletions as Parameters<typeof Y.isDeleted>[0] | undefined;
  const created = { relationships: [], binaries: [], overrides: [] } as Record<
    Entry['map'],
    string[]
  >;
  for (const { item } of itemsIn(registry.doc, step?.insertions)) {
    if (item.deleted || item.parentSub === null) continue;
    const parent = item.parent as unknown;
    const left = item.left;
    if (left && deletions && Y.isDeleted(deletions, left.id)) continue;
    for (const name of ['relationships', 'binaries', 'overrides'] as const)
      if (parent === (maps[name] as unknown)) created[name].push(item.parentSub);
  }
  const entries: Entry[] = [];
  const targets = new Set<string>();
  const keep = (map: Entry['map'], key: string): void => {
    entries.push({ map, key, value: plain(maps[map].get(key)) });
  };
  for (const key of created.relationships) {
    const holder = relationships.get(key);
    const records = isNodeMap(holder) ? [...holder.values()] : [];
    if (records.length === 0) continue;
    const targetsOf = records.map((record) => {
      const owner = record.get('ownerPart');
      const raw = record.get('rawTarget');
      if (record.get('type') !== IMAGE || record.get('targetMode') === 'External') return null;
      if (typeof owner !== 'string' || typeof raw !== 'string') return null;
      const target = resolveInternalTarget(owner, raw);
      return target.ok ? partNameKey(target.partName) : null;
    });
    if (targetsOf.includes(null)) continue;
    for (const target of targetsOf) targets.add(target!);
    keep('relationships', key);
  }
  if (entries.length === 0) return null;
  const keyOf = (name: string) => partNameKey(name.startsWith('/') ? name : `/${name}`);
  for (const key of created.binaries) if (targets.has(keyOf(key))) keep('binaries', key);
  for (const key of created.overrides) if (targets.has(keyOf(key))) keep('overrides', key);
  return { entries };
}

/** The items of `pictures` that the undo leaves in place, or null for none. */
export function undoKeepsPictures(
  registry: DocumentRegistry,
  pictures: KeptPictures | null
): ((item: Y.Item) => boolean) | null {
  if (!pictures) return null;
  const kept = new Map<unknown, Set<string>>();
  for (const { map, key } of pictures.entries) {
    const shared = registry.schema[map] as unknown;
    kept.set(shared, (kept.get(shared) ?? new Set()).add(key));
  }
  return (item) => {
    for (let at: Y.Item | null = item; at; at = holderItem(at.parent)) {
      const keys = kept.get(at.parent);
      if (keys) return at.parentSub !== null && keys.has(at.parentSub);
    }
    return false;
  };
}

/** Mark the relationships of `pictures` undone. Call it in the repair after the undo. */
export function markPicturesUndone(registry: DocumentRegistry, pictures: KeptPictures): void {
  for (const { map, key } of pictures.entries) {
    const holder = map === 'relationships' ? registry.schema.relationships.get(key) : undefined;
    if (!isNodeMap(holder)) continue;
    for (const record of holder.values())
      if (isNodeMap(record) && record.get(NODE_UNDONE_FIELD) !== true)
        record.set(NODE_UNDONE_FIELD, true);
  }
}

/** Put back each entry of `pictures` that the document lost since the undo. */
export function restorePictures(registry: DocumentRegistry, pictures: KeptPictures): void {
  for (const { map, key, value } of pictures.entries) {
    const target = registry.schema[map] as Y.Map<unknown>;
    if (!target.has(key)) target.set(key, shared(value));
  }
}
