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
import type { CanonicalPrimitiveJournal } from '@docx-editor.dev/core/collaboration/replication';
import { WML_NAMESPACE_URI } from '@docx-editor.dev/core/store';
import * as Y from 'yjs';
import { asLogicalId, idOf, parseClientClock, type LogicalId } from './identity.ts';
import type { PackageMaterializer } from './materialize.ts';
import { withdrawnText, type DeletedRun } from './paragraph-text-deletions.ts';
import type { DocumentRegistry } from './registry.ts';
import { isTextRecord, NODE_DELETED_FIELD } from './schema.ts';
import { awaitingUpdates, firstItem, mapEntry, structAt } from './yjs-items.ts';

const REMOVED = Symbol('removed stories');
const CHECKED = Symbol('checked stories');
const REMOVED_STORY_PARTS = Symbol('removed story parts');
interface RemovedParts {
  readonly entries: Map<LogicalId, Y.ID>;
  readonly view: PackageMaterializer;
  readonly ready: boolean;
}

// Capture the directory item before the journal removes it. A replacement can
// drop w:footnotes (CT_Footnotes, §17.11.15), w:endnotes (CT_Endnotes,
// §17.11.8), w:hdr (§17.10.4) or w:ftr (§17.10.3), both CT_HdrFtr.
export function removingStoryParts(
  transaction: Y.Transaction,
  registry: DocumentRegistry,
  view: PackageMaterializer,
  journal: CanonicalPrimitiveJournal
): void {
  let removed: RemovedParts | undefined;
  for (const effect of journal.effects) {
    if (effect.kind !== 'deleteXmlPart') continue;
    const parts = registry.schema.parts;
    const entry = parts.get(effect.name);
    const id = entry instanceof Y.Map && entry.get('rootId');
    if (typeof id !== 'string') continue;
    const root = asLogicalId(id);
    const node = registry.record(root);
    if (
      !node ||
      isTextRecord(node) ||
      node.namespaceUri !== WML_NAMESPACE_URI ||
      !['footnotes', 'endnotes', 'hdr', 'ftr'].includes(node.localName)
    )
      continue;
    const item = mapEntry(parts, effect.name);
    if (!item || item.deleted) continue;
    removed ??= {
      entries: new Map(),
      view,
      ready: !registry.hasUnobservedWrites() && view.current().ok,
    };
    removed.entries.set(root, item.id);
  }
  if (removed) transaction.meta.set(REMOVED_STORY_PARTS, removed);
}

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

/** The node an embed of a paragraph's text names, or undefined for a formatting anchor. */
export function embeddedId(content: Y.ContentEmbed): string | undefined {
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
  value: (id: LogicalId, text: string) => boolean,
  view?: PackageMaterializer,
  detached?: Set<LogicalId>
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
    const text = registry.inline.textOf(id);
    // The part can show an adopted note or an unwrapped paragraph that
    // no live parent lists. Read the same children on capture and Redo.
    // Inline text owns its embeds and letters, including moved letters.
    const shown = !text && view?.builtNode(id);
    if (view && shown && shown.kind !== 'textValue') {
      for (const child of shown.children) {
        const key = idOf(child);
        stack.push(key);
        if (detached && view.shownParentOf(key) !== id) detached.add(key);
      }
    } else {
      for (const child of shape.children) stack.push(child);
    }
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
  const parts = transaction.meta.get(REMOVED_STORY_PARTS) as RemovedParts | undefined;
  if (!parts && !removed.length && !embedded.size && !before?.size) return;
  const roots = new Map<LogicalId, LogicalId>();
  if (parts) for (const id of parts.entries.keys()) roots.set(id, id);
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
  const complete =
    parts?.ready !== false &&
    visitContent(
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
      },
      parts?.view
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
  const parts = transaction.meta.get(REMOVED_STORY_PARTS) as RemovedParts | undefined;
  for (const [id, owner] of content.roots) {
    const part = parts?.entries.get(id);
    if (part && Y.isDeleted(step.deletions, part)) continue;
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
  let checked = step.meta.get(CHECKED) as WeakMap<object, boolean> | undefined;
  const version = view.dirtyLogicalIds();
  const cached = checked?.get(version);
  if (cached !== undefined) return cached;
  if (!checked) step.meta.set(CHECKED, (checked = new WeakMap()));
  // This group can erase part of the story before deleting its root.
  // Undo restores both. Only the step's own deletion records authorize
  // the earlier characters. Identical typing from a peer has new clocks.
  let removed: ReturnType<typeof withdrawnText> | undefined;
  let objects: Set<string> | undefined;
  const removedObject = (id: string) => (objects ??= new Set(deletions)).has(id);
  const inspect = (roots: Iterable<LogicalId>, detached?: Set<LogicalId>) =>
    visitContent(
      registry,
      roots,
      (removed ??= withdrawnText(registry.doc, step.deletions, content.letters)),
      (id) => content.objects.has(id) || removedObject(id),
      (id, text) => content.values.get(id) === text,
      detached ? view : undefined,
      detached
    );
  // Body edits leave the other parts intact. Recheck a whole restored
  // part only when its own records change. Keep the document-wide
  // check for stories inside a part, where a move can change the owner.
  const nested: LogicalId[] = [];
  for (const root of content.roots.keys()) {
    const part = view.partVersions.of(root);
    if (!part) {
      nested.push(root);
      continue;
    }
    let safe = checked.get(part);
    if (safe === undefined) checked.set(part, (safe = inspect([root], part.detached)));
    if (!safe) {
      checked.set(version, false);
      return false;
    }
  }
  const allowed = nested.length === 0 || inspect(nested);
  checked.set(version, allowed);
  return allowed;
}
