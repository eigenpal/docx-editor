/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * What an undo or redo takes out of a paragraph's text (`w:p`, CT_P, ECMA-376 Part 1
 * §17.3.1.22) besides characters: tabs (`w:tab`, §17.3.3.32), other nodes, and format markers.
 *
 * A join moves a node and leaves a deleted item with no record, and a reader counts it to place
 * typed text beside the joined nodes (`paragraph-text-neighbors.ts`). So a history step records
 * the ones it deletes. A step that reverses this one writes new items, so nothing withdraws
 * these records.
 */
import * as Y from 'yjs';
import { textDeletionsOf } from './paragraph-text-deletions.ts';
import { marksOfText, type MarkLookup } from './paragraph-text-marks.ts';
import { INLINE_FIELD } from './paragraph-text.ts';
import { fieldOf, itemsIn, itemsWrittenSince, structAt } from './yjs-items.ts';

/** A node or marker a step wrote. Yjs drops the content of a deleted item, so it is read before. */
interface WrittenNode {
  readonly client: number;
  readonly clock: number;
  /** The node it embeds, or the nodes a format marker stands beside. */
  readonly nodes: readonly string[];
}

const nodeOf = (item: Y.Item): string | null => {
  if (!(item.content instanceof Y.ContentEmbed)) return null;
  const value: unknown = item.content.embed;
  if (!value || typeof value !== 'object' || !('n' in value)) return null;
  return typeof value.n === 'string' ? value.n : null;
};

/** The nodes beside a format marker, or null when it stands beside a character a move copied. */
function nodesBeside(marker: Y.Item, marks: MarkLookup): string[] | null {
  const nodes: string[] = [];
  for (const before of [true, false]) {
    const next = (item: Y.Item): Y.Item | null => (before ? item.left : item.right);
    let item = next(marker);
    while (item && !item.deleted && item.content instanceof Y.ContentFormat) item = next(item);
    if (!item || item.deleted) continue;
    const { client, clock } = item.id;
    if (marks.origin('move', client, before ? clock + item.length - 1 : clock)) return null;
    const node = nodeOf(item);
    if (node) nodes.push(node);
  }
  return nodes;
}

/**
 * The live nodes and markers in paragraph text that `insertions` of a history step wrote. The
 * markers around what a join copied are left out: the join wrote them where nothing is typed.
 */
export function writtenNodes(doc: Y.Doc, insertions: unknown): WrittenNode[] {
  const written: WrittenNode[] = [];
  for (const { item } of itemsIn(doc, insertions)) {
    if (item.deleted || !(item.parent instanceof Y.Text)) continue;
    const isMarker = item.content instanceof Y.ContentFormat;
    if (!isMarker && !(item.content instanceof Y.ContentEmbed)) continue;
    if (fieldOf(item.parent) !== INLINE_FIELD) continue;
    const node = nodeOf(item);
    const nodes = isMarker ? nodesBeside(item, marksOfText(item.parent)) : node ? [node] : [];
    if (nodes) written.push({ client: item.id.client, clock: item.id.clock, nodes });
  }
  return written;
}

/**
 * Record those of `written` a step deleted since clock `from`, except the nodes it put
 * elsewhere, as an undone join does, and the markers beside them.
 */
export function recordDeletedNodes(
  doc: Y.Doc,
  written: readonly WrittenNode[],
  from: number
): void {
  const gone = written.filter((id) => structAt(doc, id)?.deleted);
  if (gone.length === 0) return;
  const moved = new Set<string>();
  for (const item of itemsWrittenSince(doc, from)) {
    const node = item.deleted ? null : nodeOf(item);
    if (node) moved.add(node);
  }
  const runs = gone
    .filter(({ nodes }) => !nodes.some((node) => moved.has(node)))
    .map(({ client, clock }) => ({ client, from: clock, to: clock + 1 }));
  if (runs.length > 0) textDeletionsOf(doc).record(runs);
}
