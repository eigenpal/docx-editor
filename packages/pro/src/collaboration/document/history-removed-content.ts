/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Undo can revive a whole story without rewriting its paragraphs. A second deletion
 * must account for the text the participants now see, including typing delivered
 * while the story was absent. Keep observations on the local history step only.
 */
import * as Y from 'yjs';
import { asLogicalId, parseClientClock, type LogicalId } from './identity.ts';
import type { PackageMaterializer } from './materialize.ts';
import { withdrawnText, type DeletedRun } from './paragraph-text-deletions.ts';
import type { DocumentRegistry } from './registry.ts';
import { isTextRecord, NODE_DELETED_FIELD } from './schema.ts';
import { awaitingUpdates, firstItem, mapEntry, structAt } from './yjs-items.ts';

const REMOVED = Symbol('removed stories');
const CHECKED = Symbol('checked stories');

interface Edit {
  readonly deletions?: unknown;
  readonly meta: Map<unknown, unknown>;
}
interface RemovalPlan {
  readonly removed: readonly LogicalId[];
  readonly reinserted: ReadonlySet<LogicalId>;
  readonly unlistedAtEnd: ReadonlySet<LogicalId>;
}

interface Content {
  /** Map each story to the node whose deletion hides it. */
  readonly roots: Map<LogicalId, LogicalId>;
  readonly letters: DeletedRun[];
  readonly objects: Set<string>;
  readonly values: Map<LogicalId, string>;
  complete: boolean;
}

function contentOf(owner: Edit): Content | undefined {
  return owner.meta.get(REMOVED) as Content | undefined;
}

function embeddedId(content: Y.ContentEmbed): string | undefined {
  const value: unknown = content.getContent()[0];
  if (value && typeof value === 'object' && 'n' in value && typeof value.n === 'string')
    return value.n;
}

// wp:posOffset (ST_PositionOffset, §20.4.2.12) and wp:align
// (ST_AlignH, §20.4.2.1 or ST_AlignV, §20.4.2.2) store a position.
// Moving a drawing does not add text to the story inside it.
function isDrawingPosition(registry: DocumentRegistry, id: LogicalId): boolean {
  const parents = registry.listingParents(id);
  if (parents.length !== 1) return false;
  const parent = registry.record(parents[0]!);
  return (
    !!parent &&
    !isTextRecord(parent) &&
    parent.namespaceUri ===
      'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing' &&
    (parent.localName === 'posOffset' || parent.localName === 'align')
  );
}

// Walk record children and visible embeds. Inline runs have no record children.
// An undo can give a letter or object a new physical item without changing its identity.
function visitContent(
  registry: DocumentRegistry,
  roots: Iterable<LogicalId>,
  letter: (client: number, clock: number) => boolean,
  object: (id: string) => boolean,
  value: (id: LogicalId, text: string) => boolean
): boolean {
  const stack = [...roots];
  const seen = new Set<LogicalId>();
  function embed(key: string): boolean {
    const id = parseClientClock(key);
    const item = id && structAt(registry.doc, id);
    if (!item || !(item.content instanceof Y.ContentEmbed)) return false;
    const node = embeddedId(item.content);
    // A formatting anchor carries no document node.
    if (node === undefined) return true;
    stack.push(asLogicalId(node));
    return object(node);
  }
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const shape = registry.nodeShape(id);
    if (!shape) continue;
    // An equation (m:oMath, CT_OMath, §22.1.2.77) stores its text
    // (m:t, CT_Text, §22.1.2.116) in separate text records.
    // Replacing it can keep the equation ID and change just the text child.
    if (shape.isText) {
      if (isDrawingPosition(registry, id)) continue;
      const record = registry.record(id);
      if (!record || !isTextRecord(record) || !value(id, record.value)) return false;
      continue;
    }
    for (const child of shape.children) stack.push(child);
    const text = registry.inline.textOf(id);
    if (!text) continue;
    const { identities, hidden, incoming } = registry.inline.viewOf(id).shown(text);
    if (identities.items.length !== text.length) return false;
    for (let i = 0; i < identities.items.length; i++) {
      if (hidden.has(i)) continue;
      const client = identities.clients[i]!;
      if (client < 0 ? !embed(identities.items[i]!) : !letter(client, identities.clocks[i]!))
        return false;
    }
    for (const part of incoming) {
      if (
        part.items.length !== part.positions.length ||
        part.items.length !== part.identities.length
      )
        return false;
      for (let i = 0; i < part.items.length; i++) {
        const key = part.identities[i];
        if (key == null) {
          if (!embed(part.items[i]!)) return false;
        } else {
          const item = parseClientClock(key);
          if (!item || !letter(item.client, item.clock)) return false;
        }
      }
    }
  }
  return true;
}

/**
 * A reference deletion can remove a w:footnote (§17.11.10) or w:endnote
 * (§17.11.2), both CT_FtnEdn. A paragraph or range deletion can remove
 * a whole w:drawing (CT_Drawing, §17.3.3.9) including the paragraphs in
 * txbxContent (CT_TxbxContent, §20.4.2.38). Read them before recording
 * the text deletion. Do not scan a drawing on ordinary typing beside it.
 */
export function noteRemovedStories(
  transaction: Y.Transaction,
  registry: DocumentRegistry,
  plan: RemovalPlan,
  former: ReadonlyMap<LogicalId, readonly LogicalId[]>,
  embedded: ReadonlySet<string>,
  before: ReadonlySet<LogicalId> | undefined,
  kept: ReadonlySet<string>
): void {
  const { removed, reinserted, unlistedAtEnd } = plan;
  if (!removed.length && !embedded.size && !before?.size) return;
  const roots = new Map<LogicalId, LogicalId>();
  function take(key: string, owner?: LogicalId): void {
    if (kept.has(key)) return;
    const id = asLogicalId(key);
    const shape = registry.nodeShape(id);
    if (shape && !shape.isText && shape.children.length) roots.set(id, owner ?? id);
  }
  for (const id of embedded) take(id);
  if (before) for (const id of before) take(id);

  // An earlier operation in this group can replace an entire math run
  // (m:r, CT_R, §22.1.2.87). Keep its text even if this operation removes
  // no story. Undo can restore both the run and its containing story.
  const values = new Map<LogicalId, string>();
  function rememberValue(id: LogicalId): void {
    if (isDrawingPosition(registry, id)) return;
    const record = registry.record(id);
    if (record && isTextRecord(record)) values.set(id, record.value);
  }
  // Removing a table (w:tbl, CT_Tbl, §17.4.37), row (w:tr, CT_Row, §17.4.78),
  // cell (w:tc, CT_Tc, §17.4.65), or control (w:sdt, CT_SdtBlock, §17.5.2.29)
  // deletes the container. Its drawings keep their own records. Follow
  // only descendants the journal did not move to a surviving parent.
  const seen = new Set<LogicalId>();
  for (const root of removed) {
    const children = former.get(root);
    if (!registry.isTombstoned(root)) continue;
    const kind = registry.kindOf(root);
    if (kind === 'note') {
      roots.set(root, root);
      continue;
    }
    if (kind === 'textValue') {
      rememberValue(root);
      continue;
    }
    if (kind === 'paragraph' || !children?.length) continue;
    const stack = [...children];
    while (stack.length) {
      const id = stack.pop()!;
      if (
        seen.has(id) ||
        (reinserted.has(id) && !unlistedAtEnd.has(id)) ||
        registry.isTombstoned(id)
      )
        continue;
      seen.add(id);
      const shape = registry.nodeShape(id);
      if (!shape) continue;
      if (shape.isText) {
        rememberValue(id);
        continue;
      }
      const text = registry.inline.textOf(id);
      if (!text) {
        for (const child of shape.children) stack.push(child);
        continue;
      }
      for (let item = firstItem(text); item; item = item.right) {
        if (item.deleted || !(item.content instanceof Y.ContentEmbed)) continue;
        const key = embeddedId(item.content);
        if (key !== undefined) take(key, root);
      }
    }
  }
  if (!roots.size && !values.size) return;
  // Even a pasted page of text usually needs only one interval.
  // Reuse the numeric identities in the inline index.
  const letters: { client: number; from: number; to: number }[] = [];
  const objects = new Set<string>();
  const complete = visitContent(
    registry,
    roots.keys(),
    (client, clock) => {
      const last = letters.at(-1);
      if (last && last.client === client && last.to === clock) last.to++;
      else letters.push({ client, from: clock, to: clock + 1 });
      return true;
    },
    (id) => {
      objects.add(id);
      return true;
    },
    (id, text) => {
      values.set(id, text);
      return true;
    }
  );
  const content: Content = { roots, letters, objects, values, complete };
  transaction.meta.set(REMOVED, content);
}

/** Keep only roots the step actually deleted. A paragraph move can preserve the object. */
export function keepRemovedStories(
  transaction: Y.Transaction,
  registry: DocumentRegistry,
  step: Y.UndoManager['undoStack'][number]
): boolean {
  const content = contentOf(transaction);
  if (!content) return false;
  for (const [id, owner] of content.roots) {
    const node = registry.schema.nodes.get(owner);
    const item = node && mapEntry(node, NODE_DELETED_FIELD);
    if (!item || item.deleted || !Y.isDeleted(step.insertions, item.id)) content.roots.delete(id);
  }
  if (!content.roots.size && !content.values.size) return false;
  return carryRemovedStories(transaction, step);
}

export function carryRemovedStories(from: Edit, to: Edit, created?: ReadonlySet<string>): boolean {
  const content = contentOf(from);
  if (!content) return false;
  if (created) for (const id of content.roots.keys()) if (created.has(id)) content.roots.delete(id);
  // Preserve records from one write to the next in a group. A completed
  // group with no deleted story needs no guard on the opposite stack.
  if (!content.roots.size && created) return false;
  const earlier = contentOf(to);
  if (!earlier) to.meta.set(REMOVED, content);
  else if (earlier !== content) {
    earlier.complete &&= content.complete;
    for (const [id, owner] of content.roots) earlier.roots.set(id, owner);
    for (const run of content.letters) earlier.letters.push(run);
    for (const id of content.objects) earlier.objects.add(id);
    for (const [id, text] of content.values)
      if (!earlier.values.has(id)) earlier.values.set(id, text);
  }
  return content.roots.size > 0;
}

export function canDeleteStories(
  step: Edit,
  registry: DocumentRegistry,
  view: PackageMaterializer,
  deletions: readonly string[] | undefined
): boolean {
  const content = contentOf(step);
  if (!content?.roots.size) return true;
  if (
    !content.complete ||
    registry.hasUnobservedWrites() ||
    awaitingUpdates(registry.doc) ||
    !view.current().ok
  )
    return false;
  let checked = step.meta.get(CHECKED) as WeakMap<ReadonlySet<LogicalId>, boolean> | undefined;
  const version = view.dirtyLogicalIds();
  const cached = checked?.get(version);
  if (cached !== undefined) return cached;
  if (!checked) step.meta.set(CHECKED, (checked = new WeakMap()));
  // This group can erase part of the story before deleting its root.
  // Undo restores both. Only the step's own deletion records authorize
  // the earlier characters. Identical typing from a peer has new clocks.
  const removed = withdrawnText(registry.doc, step.deletions, content.letters);
  let objects: Set<string> | undefined;
  const removedObject = (id: string) => (objects ??= new Set(deletions)).has(id);
  const allowed = visitContent(
    registry,
    content.roots.keys(),
    removed,
    (id) => content.objects.has(id) || removedObject(id),
    (id, text) => content.values.get(id) === text
  );
  checked.set(version, allowed);
  return allowed;
}
