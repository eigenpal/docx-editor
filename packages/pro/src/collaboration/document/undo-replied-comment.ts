/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * What an undo keeps of a comment step when other participants built on it.
 *
 * An undo removes only what its author wrote. Three things that other participants add depend on
 * a comment step, and the undo would leave them with nothing to stand on:
 *
 * - A reply. Its thread entry (`w15:commentEx`, an extension with no ECMA-376 subclause) names
 *   the comment (`w:comment`, `CT_Comment`, ECMA-376 Part 1, 17.13.4.2) as its parent. Without
 *   the comment, the reply names a parent that the document does not hold. So an undo of a step
 *   with a comment that a reply from outside the step names changes nothing: the step leaves
 *   the undo stack, and the thread stays. The author can still delete the thread, and that
 *   delete removes the replies and can be undone. The same holds for a comment of the step that
 *   another participant deleted: an undo of that delete brings the comment back, and an undo of
 *   the creation meanwhile would leave it with no text and no markers. Only a step that holds
 *   one journal, which added one comment and nothing else (`isNewCommentJournal`), is dropped.
 *   Such a journal is a step of its own, and the capture marks that step
 *   (`history-group-capture.ts`). A history group can merge other edits into the step, which
 *   removes the mark, and a document update that adds a comment gets none. Such steps undo as
 *   a whole.
 * - A part that the step created. The first comment creates the comments part (`w:comments`,
 *   `CT_Comments`, 17.13.4.6) and its relationship, and the first reply creates the part for
 *   thread entries. An undo of that step would remove the part. The comments or entries that
 *   other participants wrote into it, or write into it at the same time, would show in no
 *   part. So the undo keeps the part, with its content type and its relationship, and removes
 *   only the step's own members.
 * - The content of a comment that the step created. The rule for a deleted comment above reads
 *   only a delete that this replica holds. A participant who is not connected can delete the
 *   comment and undo that delete, which lists the comment again. So the undo of the creation
 *   leaves the content of the comment in its records (`undoKeepsCommentContent`), and takes away
 *   only the listing of the comment and its markers. The comment then shows whole or not at all.
 *
 * These rules read what this replica holds when it steps, and none writes anything of its own
 * to shared state. No rule removes a reply. A reply whose parent is not in the document, after
 * an undo at the same time, an undo of a step with other edits, or a redo of the reply, shows
 * as a separate comment, and joins its thread again when the parent comes back.
 */
import * as Y from 'yjs';
import {
  resolveInternalTarget,
  WML_NAMESPACE_URI,
  type OoxmlNode,
  type OoxmlPackage,
} from '@docx-editor.dev/core/store';
import { idOf, type LogicalId } from './identity.ts';
import { W15_NAMESPACE_URI } from './materialize-part-members.ts';
import type { DocumentRegistry } from './registry.ts';
import {
  isElementRecord,
  namespaceIdOf,
  NODE_CHILDREN_FIELD,
  NODE_DELETED_FIELD,
  nodeRecordUndone,
  parseAttributeMapKey,
  unpackAttributeValue,
  type ElementRecord,
} from './schema.ts';
import { threadEntryKey } from './singleton-children.ts';
import { firstItem, holderItem, itemsIn, mapEntry } from './yjs-items.ts';

const W14_NAMESPACE_URI = 'http://schemas.microsoft.com/office/word/2010/wordml';

/** The parts that list what several participants add: comments, notes, and styles. */
const SHARED_ROOTS = new Set(['comments', 'footnotes', 'endnotes', 'styles']);

type Step = { readonly insertions?: unknown; readonly deletions?: unknown } | undefined;

function attributeOf(node: OoxmlNode, namespaceUri: string, localName: string): string | null {
  if (node.kind === 'textValue') return null;
  const found = node.attributes.find(
    (entry) => entry.namespaceUri === namespaceUri && entry.localName === localName
  );
  return found?.value ?? null;
}

/** The key of the `w14:paraId` of a comment's last paragraph, which its thread entry holds. */
function lastParaKeyOf(comment: OoxmlNode): string | null {
  if (comment.kind === 'textValue') return null;
  for (let index = comment.children.length - 1; index >= 0; index -= 1) {
    const child = comment.children[index]!;
    if (child.kind !== 'paragraph') continue;
    const paraId = attributeOf(child, W14_NAMESPACE_URI, 'paraId');
    return paraId === null ? null : threadEntryKey(paraId);
  }
  return null;
}

/** The clock of each client, by client ID, when a comment step was captured. */
export type StepClocks = Readonly<Record<string, number>>;

/** The comments of a step, as its undo finds them. */
export interface CommentStep {
  /** The comments of the step that are not tombstoned. */
  readonly comments: ReadonlySet<string>;
  /** A comment of the step is tombstoned, and the step did not write the tombstone. */
  readonly deletedByOthers: boolean;
}

/**
 * What an undo of `step` finds of `members`, the records that the step created, or null when
 * none of them is a comment.
 *
 * An author undoes a delete of their own before the creation below it. So a tombstone that the
 * step did not write, on a comment of the step on top of the stack, comes from another
 * participant's delete, and an undo of that delete brings the comment back. An undo of the
 * creation would meanwhile remove the comment's text and markers, and the comment would come
 * back empty.
 */
export function commentStepOf(
  registry: DocumentRegistry,
  step: Step,
  members: Iterable<string>
): CommentStep | null {
  const insertions = step?.insertions as Parameters<typeof Y.isDeleted>[0] | undefined;
  const comments = new Set<string>();
  let found = false;
  let deletedByOthers = false;
  for (const id of members) {
    const record = registry.record(id as LogicalId);
    if (!record || !isElementRecord(record) || record.kind !== 'comment') continue;
    found = true;
    if (!registry.isTombstoned(id as LogicalId)) {
      comments.add(id);
      continue;
    }
    const shared = registry.schema.nodes.get(id);
    const tombstone = shared ? mapEntry(shared, NODE_DELETED_FIELD) : undefined;
    const own =
      tombstone !== undefined && insertions !== undefined && Y.isDeleted(insertions, tombstone.id);
    if (!own) deletedByOthers = true;
  }
  return found ? { comments, deletedByOthers } : null;
}

/**
 * Whether a reply from outside the step names a comment of the step as its parent.
 *
 * `created` holds the logical IDs of the step's comments, and `pkg` is what the replica shows.
 * A reply counts when a thread entry names the comment's paraId as `w15:paraIdParent` and a
 * comment that is not one of the step's holds the entry's own paraId. An entry with no comment
 * of its own is no reply.
 *
 * A reply that a participant deleted counts too: shared state then holds a tombstoned thread
 * entry that names the comment, and an undo of that delete brings the reply back. Only an entry
 * that a client wrote after the step was captured (`since`) counts. An older entry belongs to a
 * deleted comment that held the same paraId: a session that opens after such a delete can mint
 * that comment's `w:id` again, and the paraId comes from the id.
 */
export function hasReplyOfOthers(
  registry: DocumentRegistry,
  pkg: OoxmlPackage,
  created: ReadonlySet<string>,
  since: StepClocks = {}
): boolean {
  /** Each comment's paraId key, with whether it is one of the step's comments. */
  const comments = new Map<string, boolean>();
  /** Each thread entry that names a parent: the entry's paraId key and its parent's. */
  const answers: { readonly paraKey: string; readonly parentKey: string }[] = [];
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'comment') {
      const key = lastParaKeyOf(node);
      if (key !== null) comments.set(key, created.has(idOf(node)));
      return;
    }
    if (node.namespaceUri === W15_NAMESPACE_URI && node.localName === 'commentEx') {
      const paraId = attributeOf(node, W15_NAMESPACE_URI, 'paraId');
      const parent = attributeOf(node, W15_NAMESPACE_URI, 'paraIdParent');
      if (paraId !== null && parent !== null) {
        answers.push({ paraKey: threadEntryKey(paraId), parentKey: threadEntryKey(parent) });
      }
      return;
    }
    // Comments and thread entries are children of their part's root.
    if (node.kind === 'paragraph' || node.kind === 'table') return;
    for (const child of node.children) visit(child);
  };
  for (const part of pkg.parts.values()) {
    const root = part.root;
    const isComments = root.namespaceUri === WML_NAMESPACE_URI && root.localName === 'comments';
    const isThreads = root.namespaceUri === W15_NAMESPACE_URI && root.localName === 'commentsEx';
    if (isComments || isThreads) visit(root);
  }
  const live = answers.some(
    ({ paraKey, parentKey }) => comments.get(parentKey) === true && comments.get(paraKey) === false
  );
  if (live) return true;
  const own = new Set([...comments].filter(([, ofStep]) => ofStep).map(([key]) => key));
  if (own.size === 0) return false;
  const w15 = namespaceIdOf(W15_NAMESPACE_URI);
  for (const [key, value] of registry.schema.attributes) {
    if (typeof value !== 'string') continue;
    const parsed = parseAttributeMapKey(key);
    if (!parsed || parsed.localName !== 'paraIdParent' || parsed.namespaceId !== w15) continue;
    if (!own.has(threadEntryKey(unpackAttributeValue(value).value))) continue;
    if (!registry.isTombstoned(parsed.logicalId)) continue;
    const written = holderItem(registry.schema.nodes.get(parsed.logicalId))?.id;
    if (written && written.clock >= (since[written.client] ?? 0)) return true;
  }
  return false;
}

/** Whether a record is a style definition (`w:style`, `CT_Style`, 17.7.4.17). */
export function isStyle(record: ElementRecord): boolean {
  return record.localName === 'style' && record.namespaceUri === WML_NAMESPACE_URI;
}

/**
 * Whether a record is a note that draws the line above the notes (`w:footnote` with a `w:type`
 * of `ST_FtnEdn`, 17.18.33, other than `normal`). The first note of a document creates them, and
 * every other note needs them, so they stay in a notes part that an undo keeps.
 */
export function isNoteSeparator(record: ElementRecord): boolean {
  if (record.localName !== 'footnote' && record.localName !== 'endnote') return false;
  const type = record.attributes.find(
    (entry) => entry.namespaceUri === WML_NAMESPACE_URI && entry.localName === 'type'
  );
  return !!type && type.value !== 'normal';
}

/** The items that `step` inserted. */
function* insertedBy(doc: Y.Doc, step: Step): Generator<Y.Item> {
  for (const { item } of itemsIn(doc, step?.insertions)) {
    yield item;
  }
}

/** The name of the relationships part of `ownerPart`. */
function relsPartNameOf(ownerPart: string): string {
  const cut = ownerPart.lastIndexOf('/');
  return `${ownerPart.slice(0, cut)}/_rels/${ownerPart.slice(cut + 1)}.rels`;
}

/**
 * The items of `step` that its undo keeps because other participants need a part that the step
 * created, or null for none.
 *
 * A part counts when the step wrote its entry in the part directory and one of these is true:
 *
 * - Its root lists a live child in an entry that the step did not write.
 * - It is the comments part, the part for thread entries, a notes part (`w:footnotes`,
 *   `CT_Footnotes`, 17.11.15, and `w:endnotes`, `CT_Endnotes`, 17.11.8), or the styles part
 *   (`w:styles`, `CT_Styles`, 17.7.4.18). A participant who has not received the undo can write
 *   a reply, a note, or a style into it at the same time, and a later redo of a reply lists the
 *   reply in it again. Without the part, that member would show in no part. A part with no
 *   members is valid.
 *
 * The undo then keeps the part's directory entry, its content type override, each relationship
 * of the step that targets it, the relationships part of that relationship's owner, and the
 * namespace declarations of the step. The root's record stays in any case
 * (`undo-delete-filter.ts`). The step's own members still leave the part.
 */
export function undoKeepsSharedParts(
  registry: DocumentRegistry,
  step: Step
): ((item: Y.Item) => boolean) | null {
  const schema = registry.schema;
  const parts = schema.parts as unknown;
  const relationships = schema.relationships as unknown;
  const insertions = step?.insertions as Parameters<typeof Y.isDeleted>[0] | undefined;
  /** Whether `root` lists a live child in an entry that the step did not write. */
  const holdsOthers = (rootId: string): boolean => {
    const children = schema.nodes.get(rootId)?.get(NODE_CHILDREN_FIELD);
    if (!(children instanceof Y.Array)) return false;
    for (let item = firstItem(children); item; item = item.right) {
      if (item.deleted || (insertions && Y.isDeleted(insertions, item.id))) continue;
      for (const id of item.content.getContent()) {
        if (typeof id !== 'string' || registry.isTombstoned(id as LogicalId)) continue;
        if (!nodeRecordUndone(schema.nodes.get(id))) return true;
      }
    }
    return false;
  };
  const kept = new Set<string>();
  const stepRelationships = new Set<string>();
  const stepParts = new Set<string>();
  for (const item of insertedBy(registry.doc, step)) {
    if (item.deleted || item.parentSub === null) continue;
    if ((item.parent as unknown) === relationships) stepRelationships.add(item.parentSub);
    if ((item.parent as unknown) !== parts) continue;
    stepParts.add(item.parentSub);
    const rootId = schema.parts.get(item.parentSub)?.get('rootId');
    const root = typeof rootId === 'string' ? registry.record(rootId as LogicalId) : null;
    if (!root || !isElementRecord(root)) continue;
    const shared =
      root.localName === 'commentsEx' ||
      (root.namespaceUri === WML_NAMESPACE_URI && SHARED_ROOTS.has(root.localName));
    if (shared || holdsOthers(rootId as string)) kept.add(item.parentSub);
  }
  if (kept.size === 0) return null;
  const keptRelationships = new Set<string>();
  for (const key of stepRelationships) {
    const entry = schema.relationships.get(key);
    if (!(entry instanceof Y.Map)) continue;
    for (const record of entry.values()) {
      if (!(record instanceof Y.Map) || record.get('targetMode') === 'External') continue;
      const owner = record.get('ownerPart');
      const raw = record.get('rawTarget');
      if (typeof owner !== 'string' || typeof raw !== 'string') continue;
      const target = resolveInternalTarget(owner, raw);
      if (!target.ok || !kept.has(target.partName)) continue;
      keptRelationships.add(key);
      // The relationship shows in its owner's relationships part, which the step can have created.
      if (stepParts.has(relsPartNameOf(owner))) kept.add(relsPartNameOf(owner));
    }
  }
  const keptOverrides = new Set([...kept].map((name) => name.toLowerCase()));
  /** The key under `map` of the entry that holds `item`, at any depth, or null. */
  const entryKeyUnder = (item: Y.Item, map: unknown): string | null => {
    let at: Y.Item | null = item;
    while (at) {
      if ((at.parent as unknown) === map) return at.parentSub;
      at = holderItem(at.parent);
    }
    return null;
  };
  return (item) => {
    const parent = item.parent as unknown;
    if (parent === (schema.overrides as unknown)) {
      return item.parentSub !== null && keptOverrides.has(item.parentSub.toLowerCase());
    }
    if (parent === (schema.namespaces as unknown)) return true;
    const part = entryKeyUnder(item, parts);
    if (part !== null) return kept.has(part);
    const relationship = entryKeyUnder(item, relationships);
    return relationship !== null && keptRelationships.has(relationship);
  };
}

/**
 * The items of a step that its undo keeps because they are the content of a comment, a style, or
 * a note separator that the step created, or null when the step created none.
 *
 * An undo of a new comment (`w:comment`, `CT_Comment`, ECMA-376 Part 1, 17.13.4.2) takes the
 * comment out of the comments part and takes its markers out of the story. Another participant
 * can list the same comment again at the same time, as an undo of a delete of it does, and that
 * participant cannot see this undo yet. The listing brings back the comment's record, but not
 * what the record holds. So the undo leaves the block-level content of the comment in place:
 * each record below the comment keeps its child listing and its text. Every replica then shows
 * the comment either whole or not at all.
 *
 * A style (`undone-resources.ts`) and the separators of a notes part can come back the same way.
 *
 * `created` holds the logical IDs of the records that the step created. `alone` says that the
 * step holds one new comment and nothing else. A paragraph of the step that no record lists now
 * is then content of the comment too: another participant's edit of the comment text puts a new
 * paragraph in place of the first one, and an undo of that edit lists the first one again.
 */
export function undoKeepsCommentContent(
  registry: DocumentRegistry,
  created: ReadonlySet<string>,
  alone = false
): ((item: Y.Item) => boolean) | null {
  const kept = new Set<string>();
  const visit = (id: string): void => {
    if (kept.has(id)) return;
    kept.add(id);
    const record = registry.record(id as LogicalId);
    if (!record || !isElementRecord(record)) return;
    for (const child of record.childIds) visit(child);
  };
  for (const id of created) {
    const record = registry.record(id as LogicalId);
    if (!record || !isElementRecord(record)) continue;
    if (record.kind === 'comment' || isStyle(record) || isNoteSeparator(record)) visit(id);
  }
  if (kept.size === 0) return null;
  if (alone) {
    for (const id of created) {
      const record = registry.record(id as LogicalId);
      // Only a paragraph: the root of a part that the step created is in no listing either.
      if (!record || !isElementRecord(record) || record.kind !== 'paragraph') continue;
      if (!kept.has(id) && registry.listingParents(id as LogicalId).length === 0) visit(id);
    }
  }
  const nodes = registry.schema.nodes as unknown;
  return (item) => {
    for (let at: Y.Item | null = item; at; at = holderItem(at.parent)) {
      if ((at.parent as unknown) === nodes) return at.parentSub !== null && kept.has(at.parentSub);
    }
    return false;
  };
}
