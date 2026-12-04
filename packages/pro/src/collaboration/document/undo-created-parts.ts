/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A header or footer part that a history step created, and that others edited since.
 *
 * Unlink from previous gives a section its own copy of a header or footer part
 * (`w:headerReference` / `w:footerReference`, CT_HdrFtrRef, ECMA-376 Part 1 §17.10.5 and
 * §17.10.2). Another participant can type in that copy at once. An undo of the Unlink takes
 * the part's directory entry and the section's reference out again, so what the other
 * participant typed shows nowhere, on every replica. An undo keeps others' edits, so the
 * undoing replica checks the step first: when a part the step created holds live content
 * that another client wrote, the step is not undone.
 */
import * as Y from 'yjs';
import { mapEntry } from './yjs-items.ts';
import { readNodeShell, childArrayOf, isNodeMap, type PackageSchema } from './schema.ts';

/** Root elements of the parts this guard covers: headers (`w:hdr`) and footers (`w:ftr`). */
const GUARDED_ROOTS = new Set(['hdr', 'ftr']);
/** Cap on node records and items read per part, so a large part costs a bounded walk. */
const MAX_NODES = 20_000;
const MAX_ITEMS = 200_000;

/** A history step as Yjs records it: the items it inserted. */
interface YjsStep {
  readonly insertions?: unknown;
}

/**
 * Whether undoing `step` would take out a header or footer part that holds live content
 * written by a client other than `ownClient`.
 */
export function stepRemovesOthersHeaderEdits(
  schema: PackageSchema,
  step: unknown,
  ownClient: number
): boolean {
  const insertions = (step as YjsStep | undefined)?.insertions;
  if (!((insertions as { clients?: unknown } | undefined)?.clients instanceof Map)) return false;
  let found = false;
  schema.parts.forEach((entry, name) => {
    if (found || !isNodeMap(entry)) return;
    const item = mapEntry(schema.parts, name);
    if (
      !item ||
      item.deleted ||
      !Y.isDeleted(insertions as Parameters<typeof Y.isDeleted>[0], item.id)
    )
      return;
    const rootId = entry.get('rootId');
    if (typeof rootId !== 'string') return;
    const root = schema.nodes.get(rootId);
    if (!isNodeMap(root) || !GUARDED_ROOTS.has(readNodeShell(root).localName)) return;
    found = holdsOthersContent(schema.nodes, rootId, ownClient);
  });
  return found;
}

/** Whether the part under `rootId` holds a live item that another client wrote. */
function holdsOthersContent(
  nodes: Y.Map<Y.Map<unknown>>,
  rootId: string,
  ownClient: number
): boolean {
  const budget = { items: MAX_ITEMS };
  const seen = new Set<string>();
  const queue = [rootId];
  while (queue.length > 0 && seen.size < MAX_NODES) {
    const id = queue.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const record = nodes.get(id);
    if (!isNodeMap(record)) continue;
    if (typeHoldsOthers(record, ownClient, budget)) return true;
    const children = childArrayOf(record);
    if (children) for (const child of children.toArray()) queue.push(child);
  }
  return false;
}

/** Whether a shared type, or a type nested in it, holds a live item of another client. */
function typeHoldsOthers(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any shared type: map, array, or text
  type: Y.AbstractType<any>,
  ownClient: number,
  budget: { items: number }
): boolean {
  const items: Y.Item[] = [];
  if (type instanceof Y.Map) {
    for (const item of type._map.values()) items.push(item);
  } else {
    for (let item = type._start; item; item = item.right) items.push(item);
  }
  for (const item of items) {
    if (--budget.items < 0) return false;
    if (item.deleted) continue;
    if (item.id.client !== ownClient) return true;
    const nested = item.content instanceof Y.ContentType ? item.content.type : null;
    if (nested && typeHoldsOthers(nested, ownClient, budget)) return true;
  }
  return false;
}
