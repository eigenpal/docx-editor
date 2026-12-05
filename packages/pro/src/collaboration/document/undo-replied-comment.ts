/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * What an undo keeps of a comment step when other participants built on it.
 *
 * An undo removes only what its author wrote. Two things that other participants add depend on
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
 *   nothing but comments is dropped. A new comment is a step of its own
 *   (`history-group-capture.ts`), so only a history group can hold a comment with other edits,
 *   and such a group undoes as a whole.
 * - A part that the step created. The first comment creates the comments part (`w:comments`,
 *   `CT_Comments`, 17.13.4.6) and its relationship, and the first reply creates the part for
 *   thread entries. An undo of that step would remove the part. The comments or entries that
 *   other participants wrote into it, or write into it at the same time, would show in no
 *   part. So the undo keeps the part, with its content type and its relationship, and removes
 *   only the step's own members.
 *
 * Both rules read what this replica holds when it steps, and neither writes anything of its own
 * to shared state. No rule removes a reply. A reply whose parent is not in the document, after
 * an undo at the same time, an undo of a group, or a redo of the reply, shows as a separate
 * comment, and joins its thread again when the parent comes back.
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
import { INLINE_FIELD } from './paragraph-text.ts';
import {
  isElementRecord,
  NODE_CHILDREN_FIELD,
  NODE_DELETED_FIELD,
  nodeRecordUndone,
} from './schema.ts';
import { threadEntryKey } from './singleton-children.ts';
import { deleteSetRuns, fieldOf, firstItem, holderItem, mapEntry, structAt } from './yjs-items.ts';

const W14_NAMESPACE_URI = 'http://schemas.microsoft.com/office/word/2010/wordml';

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

/** The comments of a step, as its undo finds them. */
export interface CommentStep {
  /** The live comments that the step created or listed. */
  readonly comments: ReadonlySet<string>;
  /** A comment of the step is tombstoned, and the step did not write the tombstone. */
  readonly deletedByOthers: boolean;
  /**
   * The step holds nothing but comments: every character it wrote is comment text, every
   * inline element it wrote is a comment marker, and it removed no text.
   */
  readonly commentsOnly: boolean;
}

const MARKER_KINDS = new Set(['commentRangeStart', 'commentRangeEnd', 'commentReference']);
/** A comment's paragraph is its child, and a run property container nests a few levels. */
const MAX_DEPTH = 6;

function kindOf(registry: DocumentRegistry, id: string): string | null {
  const record = registry.record(id as LogicalId);
  return record && isElementRecord(record) ? record.kind : null;
}

/** The paragraph that holds the shared text of `item`, or null. */
function paragraphOf(registry: DocumentRegistry, item: Y.Item): string | null {
  const text = item.parent;
  if (!(text instanceof Y.Text) || fieldOf(text) !== INLINE_FIELD) return null;
  const record = holderItem(text)?.parent;
  const holder = record instanceof Y.Map ? holderItem(record) : null;
  return holder && (holder.parent as unknown) === registry.schema.nodes ? holder.parentSub : null;
}

function insideOneOf(
  registry: DocumentRegistry,
  id: string,
  comments: ReadonlySet<string>
): boolean {
  let at: string | undefined = id;
  for (let depth = 0; at !== undefined && depth < MAX_DEPTH; depth += 1) {
    if (comments.has(at)) return true;
    at = registry.listingParents(at as LogicalId)[0];
  }
  return false;
}

/**
 * The comments of `step`, or null when it created and listed none.
 *
 * A step holds a comment when it created the comment's record, or when it wrote the entry that
 * lists the comment, as the step that a redo pushes does: a redo lists the kept record again and
 * creates none.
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
  created: ReadonlySet<string>
): CommentStep | null {
  const insertions = step?.insertions as Parameters<typeof Y.isDeleted>[0] | undefined;
  const found = new Set<string>();
  for (const id of created) if (kindOf(registry, id) === 'comment') found.add(id);
  const written: Y.Item[] = [];
  for (const item of insertedBy(registry.doc, step)) {
    if (item.deleted) continue;
    written.push(item);
    const parent = item.parent;
    if (!(parent instanceof Y.Array) || fieldOf(parent) !== NODE_CHILDREN_FIELD) continue;
    for (const id of item.content.getContent()) {
      if (typeof id === 'string' && kindOf(registry, id) === 'comment') found.add(id);
    }
  }
  if (found.size === 0) return null;
  const comments = new Set<string>();
  let deletedByOthers = false;
  for (const id of found) {
    if (!registry.isTombstoned(id as LogicalId)) {
      comments.add(id);
      continue;
    }
    const record = registry.schema.nodes.get(id);
    const tombstone = record ? mapEntry(record, NODE_DELETED_FIELD) : undefined;
    const own = tombstone !== undefined && insertions !== undefined;
    if (!(own && Y.isDeleted(insertions, tombstone.id))) deletedByOthers = true;
  }
  let commentsOnly = true;
  for (const item of written) {
    const paragraph = paragraphOf(registry, item);
    if (paragraph === null) continue;
    if (item.content instanceof Y.ContentString) {
      if (!insideOneOf(registry, paragraph, found)) commentsOnly = false;
    } else if (item.content instanceof Y.ContentEmbed) {
      const embed = item.content.getContent()[0] as { n?: unknown } | undefined;
      const kind = typeof embed?.n === 'string' ? kindOf(registry, embed.n) : null;
      if (kind === null || !MARKER_KINDS.has(kind)) commentsOnly = false;
    }
  }
  // Text or an inline element that the step removed, and did not write itself, is another edit.
  for (const run of deleteSetRuns((step as { deletions?: unknown } | undefined)?.deletions)) {
    for (let clock = run.clock; commentsOnly && clock < run.clock + run.length;) {
      const item = structAt(registry.doc, { client: run.client, clock });
      if (!item) break;
      clock = item.id.clock + item.length;
      if (insertions && Y.isDeleted(insertions, item.id)) continue;
      const text =
        item.content instanceof Y.ContentString || item.content instanceof Y.ContentEmbed;
      if (text && paragraphOf(registry, item) !== null) commentsOnly = false;
    }
  }
  return { comments, deletedByOthers, commentsOnly };
}

/**
 * Whether `pkg` shows a comment of the step that a reply from outside the step names as its
 * parent.
 *
 * `created` holds the logical IDs of the step's comments. A reply counts when a thread entry
 * names the comment's paraId as `w15:paraIdParent` and a comment that is not one of the step's
 * holds the entry's own paraId. An entry with no comment of its own is no reply.
 */
export function hasReplyOfOthers(pkg: OoxmlPackage, created: ReadonlySet<string>): boolean {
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
  return answers.some(
    ({ paraKey, parentKey }) => comments.get(parentKey) === true && comments.get(paraKey) === false
  );
}

/** The items that `step` inserted. */
function* insertedBy(doc: Y.Doc, step: Step): Generator<Y.Item> {
  for (const run of deleteSetRuns(step?.insertions)) {
    for (let clock = run.clock; clock < run.clock + run.length;) {
      const item = structAt(doc, { client: run.client, clock });
      if (!item) break;
      clock = item.id.clock + item.length;
      yield item;
    }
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
 * - It is the comments part or the part for thread entries. A participant who has not received
 *   the undo can write a reply into it at the same time, and a later redo of a reply lists the
 *   reply in it again. Without the part, that reply would show in no part. A comment part with
 *   no members is not written to a saved file.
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
    const commentPart = root.kind === 'comments' || root.localName === 'commentsEx';
    if (commentPart || holdsOthers(rootId as string)) kept.add(item.parentSub);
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
