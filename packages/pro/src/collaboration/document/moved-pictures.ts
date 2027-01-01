/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A picture stays where one participant moved it while another deletes the paragraph it left.
 *
 * A move of a picture (`w:drawing`, CT_Drawing, ECMA-376 Part 1 §17.3.3.9) to the text of
 * another paragraph (`w:p`, CT_P, §17.3.1.22) keeps its record. The deletion of the paragraph
 * it left deletes that record, because nothing else held it there, and the moved picture went
 * with it.
 *
 * So each replica remembers, of its own edits, the paragraphs its moves took a picture from,
 * and the paragraphs its deletions took with a picture in them. After an update from
 * elsewhere it writes as not deleted each picture that a paragraph in the document holds and
 * whose record one edit deleted together with one of those paragraphs. Either the
 * participant who moved the picture or the one who deleted the paragraph writes that,
 * whichever receives the other's edit. Another replica remembers neither edit, writes
 * nothing, and receives the record from them.
 *
 * A deletion of the picture alone stands, also after a deletion of the paragraph it left.
 * Enter and a join move a picture with the content around it, and the picture then goes with
 * that content.
 *
 * The memory is not in shared state. A move mark on the picture (`paragraph-text-marks.ts`)
 * would be, but every release takes the first move mark in a text for the place where a split
 * cut it, so a mark on a picture changed which paragraph shows split text.
 */
import * as Y from 'yjs';
import { embeddedId } from './history-removed-content.ts';
import type { LogicalId } from './identity.ts';
import { isOutOfDocument } from './paragraph-inline-index.ts';
import { itemIdentity } from './paragraph-text-identity.ts';
import { marksOfText } from './paragraph-text-marks.ts';
import type { MoveStep } from './paragraph-text-moves.ts';
import type { DocumentRegistry } from './registry.ts';
import { isNodeMap, NODE_DELETED_FIELD } from './schema.ts';
import { splitPointsOf } from './split-points.ts';
import { firstItem, mapEntry } from './yjs-items.ts';

/** The transaction origin of the repair; no undo stack tracks it. */
const KEEP_MOVED_ORIGIN = Symbol('docx-keep-moved-picture');

/** How many pictures a replica remembers; the oldest go first. */
const MAX_PICTURES = 1024;

/** The clock of each client up to which a replica had seen shared state. */
type Seen = ReadonlyMap<number, number>;

/** The paragraphs one picture left by this replica's edits. */
interface Left {
  /** Those a move of the picture itself took it from. */
  readonly moved: Set<LogicalId>;
  /** Those a deletion took with it, and what this replica had seen then. */
  readonly removed: Map<LogicalId, Seen>;
  /** The last deletion of the picture that came with one of those paragraphs, or null. */
  taken: { readonly deletion: Y.ID; readonly paragraphs: ReadonlySet<LogicalId> } | null;
}
const memory = new WeakMap<Y.Doc, Map<LogicalId, Left>>();

/** One paragraph's planned write, as `applyInlinePlan` describes it. */
interface EmbedWrite {
  readonly id: LogicalId;
  readonly before: readonly { readonly insert: unknown }[];
  readonly after: readonly { readonly insert: unknown }[];
  readonly steps: readonly MoveStep[];
}

function leftOf(doc: Y.Doc, picture: LogicalId): Left {
  let pictures = memory.get(doc);
  if (!pictures) memory.set(doc, (pictures = new Map()));
  const known = pictures.get(picture) ?? { moved: new Set(), removed: new Map(), taken: null };
  pictures.delete(picture);
  pictures.set(picture, known);
  if (pictures.size > MAX_PICTURES) pictures.delete(pictures.keys().next().value!);
  return known;
}

/** The record an embedded object names, or null. */
function nodeOf(insert: unknown): LogicalId | null {
  const node = typeof insert === 'object' && insert !== null ? (insert as { n?: unknown }).n : null;
  return typeof node === 'string' ? (node as LogicalId) : null;
}

/**
 * Remember each picture that one edit took from one paragraph and put in another. The edit
 * split, joined and removed no paragraph, so the picture itself moved.
 */
export function rememberMovedPictures(
  registry: DocumentRegistry,
  writes: readonly EmbedWrite[]
): void {
  const from = new Map<LogicalId, LogicalId>();
  for (const { id, before, steps } of writes) {
    for (const step of steps) {
      const node = step.op === 'del' ? nodeOf(before[step.before]!.insert) : null;
      if (node !== null) from.set(node, id);
    }
  }
  if (from.size === 0) return;
  for (const { id, after, steps } of writes) {
    for (const step of steps) {
      const node = step.op === 'ins' ? nodeOf(after[step.after]!.insert) : null;
      const source = node === null ? undefined : from.get(node);
      if (!source || source === id) continue;
      const { moved } = leftOf(registry.doc, node!);
      moved.add(source);
      moved.delete(id);
    }
  }
}

/** What this replica has seen of shared state now. */
export function seenNow({ doc: { store } }: DocumentRegistry): Seen {
  return new Map(
    Array.from(store.clients.keys(), (client) => [client, Y.getState(store, client)] as const)
  );
}

/** Remember the paragraphs that a deletion took with `picture` in them, and what it had seen. */
export function rememberRemovedPicture(
  registry: DocumentRegistry,
  picture: LogicalId,
  holders: Iterable<LogicalId>,
  seen: Seen
): void {
  const { removed } = leftOf(registry.doc, picture);
  for (const holder of holders) removed.set(holder, seen);
}

/**
 * After each transaction: note the remembered pictures it deleted, and the paragraphs they left
 * that the same edit deleted. An edit is one transaction here and mostly arrives as one update,
 * so a deletion of the picture alone, before or after one of its paragraph, names no paragraph.
 * Edits made offline can arrive merged: two deletions then count as one, and the picture stays.
 */
export function noteTakenPictures(transaction: Y.Transaction, registry: DocumentRegistry): void {
  for (const [id, left] of memory.get(transaction.doc) ?? []) {
    const deletion = deletionOf(registry, id);
    if (!deletion || !writtenIn(transaction, deletion)) continue;
    const paragraphs = new Set<LogicalId>();
    for (const paragraph of [...left.moved, ...left.removed.keys()])
      if (wentInOneEdit(transaction, registry, paragraph, deletion)) paragraphs.add(paragraph);
    left.taken = paragraphs.size > 0 ? { deletion, paragraphs } : null;
  }
}

const writtenIn = (transaction: Y.Transaction, { client, clock }: Y.ID): boolean =>
  clock >= (transaction.beforeState.get(client) ?? 0);

/**
 * After an update from elsewhere: keep each picture that one participant moved and another
 * deleted with the paragraph it left. The value is `false`, not an empty key: the participant
 * who deleted it writes an emptied deletion again (`tombstone-guard.ts`).
 */
export function keepMovedPictures(transaction: Y.Transaction, registry: DocumentRegistry): void {
  const pictures = transaction.local ? undefined : memory.get(transaction.doc);
  if (!pictures) return;
  const kept = [...pictures].flatMap(([id, left]) =>
    wentWithItsParagraph(registry, id, left) ? [id] : []
  );
  if (kept.length === 0) return;
  transaction.doc.transact(() => {
    for (const id of kept) registry.schema.nodes.get(id)!.set(NODE_DELETED_FIELD, false);
  }, KEEP_MOVED_ORIGIN);
}

/** Whether a paragraph in the document holds a moved picture whose old paragraph took it along. */
function wentWithItsParagraph(registry: DocumentRegistry, id: LogicalId, left: Left): boolean {
  const { taken } = left;
  if (!taken || !registry.hasNode(id) || !registry.isTombstoned(id)) return false;
  const deletion = deletionOf(registry, id);
  if (!deletion || !Y.compareIDs(deletion, taken.deletion)) return false;
  const holders = [...registry.inline.holdersOf(id)].filter(
    (holder) => !isOutOfDocument(registry, holder) && holdsPicture(registry, holder, id)
  );
  if (holders.length === 0) return false;
  const { client } = taken.deletion;
  const own = client === registry.doc.clientID;
  // What this replica deleted itself, it had already moved.
  for (const paragraph of own ? [] : left.moved) if (taken.paragraphs.has(paragraph)) return true;
  for (const [paragraph, seen] of left.removed) {
    if (!taken.paragraphs.has(paragraph)) continue;
    if (holders.some((holder) => !cameWith(registry, holder, paragraph, seen))) return true;
    // The text of the paragraph can be collected after this update, so this answer stays.
    left.removed.delete(paragraph);
  }
  return false;
}

function holdsPicture(registry: DocumentRegistry, holder: LogicalId, picture: LogicalId): boolean {
  const text = registry.inline.textOf(holder);
  for (let item = text && firstItem(text); item; item = item.right) {
    if (item.deleted || !(item.content instanceof Y.ContentEmbed)) continue;
    if (embeddedId(item.content) === picture) return true;
  }
  return false;
}

/**
 * Whether `holder` got content of `paragraph` that this replica had not seen when it deleted
 * that paragraph: Enter split `holder` off it, or a join or Enter copied its text there.
 */
function cameWith(
  registry: DocumentRegistry,
  holder: LogicalId,
  paragraph: LogicalId,
  seen: Seen
): boolean {
  const unseen = (id: Y.ID) => id.clock >= (seen.get(id.client) ?? 0);
  const { nodes } = registry.schema;
  // The nearest split point comes last. One from before the deletion tells nothing.
  let split = holder;
  for (const { source } of splitPointsOf(nodes.get(holder)).reverse()) {
    const created = nodes.get(split)?._item;
    if (!created || !unseen(created.id)) break;
    if (source === paragraph) return true;
    split = source;
  }
  const text = registry.inline.textOf(holder);
  const old = registry.inline.textOf(paragraph);
  if (!text || !old) return false;
  const marks = marksOfText(text);
  let identities: Set<string> | null = null;
  for (let item = firstItem(text); item; item = item.right) {
    if (!unseen(item.lastId)) continue;
    for (let offset = 0; offset < item.length; offset += 1) {
      if (!marks.origin('move', item.id.client, item.id.clock + offset)) continue;
      identities ??= identitiesOf(old);
      if (identities.has(itemIdentity(text, item, offset))) return true;
    }
  }
  return false;
}

/** The characters a text holds or held, by identity. */
function identitiesOf(text: Y.Text): Set<string> {
  const identities = new Set<string>();
  for (let item = firstItem(text); item; item = item.right)
    for (let offset = 0; offset < item.length; offset += 1)
      identities.add(itemIdentity(text, item, offset));
  return identities;
}

/**
 * Whether the edit that wrote `deletion` also deleted `paragraph`, or what holds it. An edit
 * deletes the paragraph first. One update can hold several edits of a participant who was
 * offline: a picture they deleted before its paragraph was deleted alone.
 */
function wentInOneEdit(
  transaction: Y.Transaction,
  registry: DocumentRegistry,
  paragraph: LogicalId,
  deletion: Y.ID
): boolean {
  let at: LogicalId | null = paragraph;
  for (let depth = 0; at !== null && depth <= registry.limits.maxTreeDepth; depth += 1) {
    const other = deletionOf(registry, at);
    if (other && registry.isTombstoned(at))
      return (
        other.client === deletion.client &&
        other.clock < deletion.clock &&
        writtenIn(transaction, other)
      );
    at = registry.parentOf(at);
  }
  return false;
}

function deletionOf(registry: DocumentRegistry, id: LogicalId): Y.ID | null {
  const record = registry.schema.nodes.get(id);
  return isNodeMap(record) ? (mapEntry(record, NODE_DELETED_FIELD)?.id ?? null) : null;
}
