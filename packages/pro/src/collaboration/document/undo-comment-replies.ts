/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Comments and thread entries that an undo or redo left with nothing to name them stay out.
 *
 * An undo of the first comment's creation can take away the comments part (`w:comments`,
 * `CT_Comments`, ECMA-376 Part 1, 17.13.4.6), or the commentsExtended part, that its step
 * created. The replies that other participants wrote into that part (`w:comment`, `CT_Comment`,
 * 17.13.4.2), and their thread entries (`w15:commentEx`, an extension with no ECMA-376
 * subclause), are then listed by no part. The materializer adopts such members into the next
 * part of the same kind that a participant creates, so a later comment brings them back with
 * no parent and no markers.
 *
 * So after the step and the removal of the replies (`removeCommentReplies`), the stepping
 * replica tombstones each such record that the package no longer names: a comment that no
 * record and no marker (17.13.4.3 to 17.13.4.5) names, and a thread entry whose `w15:paraId` no
 * comment paragraph holds.
 */
import { WML_NAMESPACE_URI, type OoxmlNode, type OoxmlPackage } from '@docx-editor.dev/core/store';
import type { CollaborationDocumentPort } from '@docx-editor.dev/core/collaboration/replication';
import { RESTORE_ORIGIN } from './paragraph-text-restore.ts';
import type { PackageMaterializer } from './materialize.ts';
import { idOf, type LogicalId } from './identity.ts';
import { W15_NAMESPACE_URI } from './materialize-part-members.ts';
import type { DocumentRegistry } from './registry.ts';
import { isNodeMap, nodeRecordUndone } from './schema.ts';

const W14_NAMESPACE_URI = 'http://schemas.microsoft.com/office/word/2010/wordml';
const MARKER_KINDS = new Set(['commentRangeStart', 'commentRangeEnd', 'commentReference']);

function walk(node: OoxmlNode, visit: (node: OoxmlNode) => boolean): void {
  if (!visit(node) || node.kind === 'textValue') return;
  for (const child of node.children) walk(child, visit);
}

function attributeOf(node: OoxmlNode, namespaceUri: string, localName: string): string | null {
  if (node.kind === 'textValue') return null;
  const found = node.attributes.find(
    (entry) => entry.namespaceUri === namespaceUri && entry.localName === localName
  );
  return found?.value ?? null;
}

function isThreadEntryNode(node: OoxmlNode): boolean {
  return (
    node.kind === 'generic' &&
    node.namespaceUri === W15_NAMESPACE_URI &&
    node.localName === 'commentEx'
  );
}

/** What a package names: comment ids, from records and markers, and comment paraIds. */
interface Named {
  readonly commentIds: Set<string>;
  readonly paraIds: Set<string>;
}

function namedIn(pkg: OoxmlPackage): Named {
  const named: Named = { commentIds: new Set(), paraIds: new Set() };
  for (const part of pkg.parts.values()) {
    walk(part.root, (node) => {
      if (node.kind === 'comment') {
        const id = attributeOf(node, WML_NAMESPACE_URI, 'id');
        if (id !== null) named.commentIds.add(id);
        walk(node, (inner) => {
          if (inner.kind !== 'paragraph') return true;
          const paraId = attributeOf(inner, W14_NAMESPACE_URI, 'paraId');
          if (paraId !== null) named.paraIds.add(paraId.toUpperCase());
          return false;
        });
        return false;
      }
      if (MARKER_KINDS.has(node.kind)) {
        const id = attributeOf(node, WML_NAMESPACE_URI, 'id');
        if (id !== null) named.commentIds.add(id);
        return false;
      }
      return true;
    });
  }
  return named;
}

/**
 * The comment records and thread entries of `before` that `after` no longer names and that
 * shared state still holds live and not marked undone.
 */
export function unnamedCommentRecords(
  registry: DocumentRegistry,
  before: OoxmlPackage,
  after: OoxmlPackage
): LogicalId[] {
  const candidates: LogicalId[] = [];
  let named: Named | null = null;
  for (const part of before.parts.values()) {
    walk(part.root, (node) => {
      if (node.kind === 'comment') {
        named ??= namedIn(after);
        const id = attributeOf(node, WML_NAMESPACE_URI, 'id');
        if (id !== null && !named.commentIds.has(id)) candidates.push(idOf(node));
        return false;
      }
      if (isThreadEntryNode(node)) {
        named ??= namedIn(after);
        const paraId = attributeOf(node, W15_NAMESPACE_URI, 'paraId');
        if (paraId !== null && !named.paraIds.has(paraId.toUpperCase())) {
          candidates.push(idOf(node));
        }
        return false;
      }
      return node.kind !== 'paragraph';
    });
  }
  return candidates.filter((id) => {
    const record = registry.schema.nodes.get(id);
    return isNodeMap(record) && !registry.isTombstoned(id) && !nodeRecordUndone(record);
  });
}

/** Before an undo or redo: the package, when `port` can remove replies, or null. */
export function packageBeforeStep(
  port: CollaborationDocumentPort | null,
  materializer: PackageMaterializer
): OoxmlPackage | null {
  if (!port?.removeCommentReplies) return null;
  const before = materializer.current();
  return before.ok ? before.package : null;
}

/**
 * After the step: remove the replies of each comment it took away, with their markers and
 * thread entries, and tombstone the records that no part names any more.
 *
 * Both writes stay outside shared undo, and a redo of the step does not bring the replies
 * back. A redo that did would restore another participant's comment IDs, which that
 * participant can already have used again for a new comment, and two comments would then share
 * one `w:id`.
 */
export function removeRepliesOfStep(
  registry: DocumentRegistry,
  materializer: PackageMaterializer,
  port: CollaborationDocumentPort | null,
  before: OoxmlPackage
): void {
  port?.removeCommentReplies?.(before);
  const after = materializer.current();
  if (!after.ok) return;
  const unnamed = unnamedCommentRecords(registry, before, after.package);
  if (unnamed.length === 0) return;
  registry.doc.transact(() => {
    for (const id of unnamed) registry.tombstone(id);
  }, RESTORE_ORIGIN);
}
