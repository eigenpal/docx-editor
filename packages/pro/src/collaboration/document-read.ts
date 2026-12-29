/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Server-side read of one collaboration room: shared state to `.docx` bytes, joining nothing.
 */

import * as Y from 'yjs';
import {
  writeOoxmlPackage,
  writeOoxmlPackageKeepingRevisionIds,
  type OoxmlPackage,
} from '@docx-editor.dev/core/store';
import { needsExpansion, readRoom, RoomBridge, roomFailure } from './compact/bridge.ts';
import { DocumentRegistry, PackageMaterializer } from './document/index.ts';
import {
  admitSharedState,
  canComparePreviousExport,
  indexPreviousRoomForComparison,
  refuseChangedRoom,
} from './document-bootstrap.ts';
import { awaitingUpdates, fieldOf, pendingUpdate } from './document/yjs-items.ts';
import { asLogicalId, type LogicalId } from './document/identity.ts';
import { INLINE_FIELD } from './document/paragraph-text.ts';
import { TEXT_MARKS_KEY } from './document/paragraph-text-marks.ts';
import { TEXT_DELETIONS_KEY } from './document/paragraph-text-deletions.ts';
import { SHARED_BLOBS_KEY, SharedBlobStore } from './shared-blob-store.ts';
import { CollaborationSchemaError } from './errors.ts';
import { isOutOfDocument } from './document/paragraph-inline-index.ts';
import { droppedContentDetail } from './document/schema.ts';

/**
 * Read the document a synchronized `Y.Doc` holds, as `.docx` bytes.
 *
 * This is the server side of a room: export, autosave to your own storage, search indexing, a
 * nightly PDF, a webhook. It JOINS NOTHING. There is no identity, no `Awareness` and no
 * session, so the job that calls it never appears in anyone's avatar stack, and it creates no
 * editing gate, so it cannot write back.
 *
 * Wait for initial sync and all missing updates first. This read sees only applied edits.
 * It cannot identify a complete export while Yjs still holds updates for later delivery.
 * A document that was never seeded refuses with `not-initialized`.
 *
 * Use `collaborationServerExtension` with `storage` for automatic room storage and export.
 *
 * Synchronous, and it materializes the whole package per call — this is a job, not a render.
 *
 * @throws CollaborationSchemaError — `not-initialized`, `concurrent-seed`,
 * `protocol-version-mismatch`, `schema-version-mismatch`, `blob-digest-mismatch`,
 * `invalid-baseline`, `materialize-dropped-content`, `no-main-document-part`, or a limit code.
 * @public
 */
export function readCollaborationDocument(ydoc: Y.Doc): Uint8Array {
  return readRoom(ydoc, (records) => readRoomDocument(records, writeOoxmlPackage));
}

/**
 * {@link readCollaborationDocument}, keeping every revision `w:id` as the room holds it.
 *
 * For bytes that go back into a room, as compaction and migration seed a new generation
 * with them: participants must see the same revisions, grouped the same way, after the new
 * generation as before it. A file for anyone to open uses {@link readCollaborationDocument}.
 *
 * @internal
 */
export function readCollaborationDocumentKeepingRevisionIds(ydoc: Y.Doc): Uint8Array {
  return readRoom(ydoc, (records) =>
    readRoomDocument(records, writeOoxmlPackageKeepingRevisionIds)
  );
}

/**
 * Compare an earlier export with this build's view of the same records.
 * Never seed a replacement with the comparison bytes or admit a session from them.
 * @internal
 */
export function previousExportForComparison(ydoc: Y.Doc, format: string | null): Uint8Array | null {
  if (!canComparePreviousExport(format)) return null;
  return readRoomDocument(ydoc, writeOoxmlPackage, (registry, blobs, room) => {
    indexPreviousRoomForComparison(registry, blobs, room);
    checkRemovedParagraphs(registry);
  });
}

/**
 * A 1.6.6.2 join can leave live w:t characters (CT_Text, §17.3.3.31) in a
 * removed w:p (CT_P, §17.3.1.22) without a destination. Both exports then
 * omit the same typing. Never guess whether a removal was intentional.
 * Compare identities so equal letters in another paragraph cannot mask it.
 */
function checkRemovedParagraphs(registry: DocumentRegistry): void {
  const missing = new Set<string>();
  for (const key of registry.schema.nodes.keys()) {
    const id = asLogicalId(key);
    if (!registry.isTombstoned(id) || registry.kindOf(id) !== 'paragraph') continue;
    const text = registry.inline.textOf(id);
    if (!text?.length) continue;
    const { identities } = registry.inline.viewOf(id).shown(text);
    let at = 0;
    for (const op of text.toDelta()) {
      if (typeof op.insert !== 'string') {
        at++;
        continue;
      }
      const end = at + op.insert.length;
      for (; at < end; at++) {
        const identity = identities.ids[at];
        if (identity && !identities.deleted[at]) missing.add(identity);
      }
    }
  }
  if (!missing.size) return;
  for (const key of registry.schema.nodes.keys()) {
    const id = asLogicalId(key);
    const text = registry.inline.textOf(id);
    if (!text?.length || isOutOfDocument(registry, id)) continue;
    const shown = registry.inline.viewOf(id).shown(text);
    shown.identities.ids.forEach((identity, at) => {
      if (identity && !shown.hidden.has(at)) missing.delete(identity);
    });
    for (const piece of shown.incoming)
      for (const identity of piece.identities) if (identity) missing.delete(identity);
    if (!missing.size) return;
  }
  throw new CollaborationSchemaError(
    'invalid-baseline',
    'A removed paragraph contains text with no visible destination. Keep the original room and verify the export before migration.'
  );
}

function readRoomDocument(
  ydoc: Y.Doc,
  write: (pkg: OoxmlPackage) => Uint8Array,
  check = admitSharedState
): Uint8Array {
  const registry = new DocumentRegistry(ydoc);
  let materializer: PackageMaterializer | null = null;
  // Owned here, so released here — whether the read succeeded or refused. This runs once per
  // export on a document that lives as long as the room, so a leaked observer would make
  // every later transaction in the room pay for every export ever taken from it.
  try {
    requireInitialized(registry);
    // An export reads the room as a joining peer does.
    const blobs = new SharedBlobStore(ydoc.getMap<Uint8Array>(SHARED_BLOBS_KEY));
    check(registry, blobs, ydoc);
    materializer = new PackageMaterializer(registry, blobs);
    return write(checkedPackage(materializer, blobs));
  } finally {
    materializer?.destroy();
    registry.destroy();
  }
}

function requireInitialized(registry: DocumentRegistry): void {
  if (
    registry.schema.meta.get('initialized') !== true ||
    typeof registry.schema.meta.get('documentId') !== 'string'
  ) {
    throw new CollaborationSchemaError('not-initialized');
  }
}

function checkedPackage(materializer: PackageMaterializer, blobs: SharedBlobStore): OoxmlPackage {
  const materialized = materializer.current();
  const poisoned = blobs.poisonedDigest();
  // A blob that does not hash to its key reads downstream as a blob that is not there.
  if (poisoned) throw new CollaborationSchemaError('blob-digest-mismatch', poisoned);
  if (!materialized.ok) throw new CollaborationSchemaError(materialized.code);
  const dropped = droppedContentDetail(materialized.issues);
  if (dropped) throw new CollaborationSchemaError('materialize-dropped-content', dropped);
  if (!materialized.package.parts.has(materialized.package.mainDocumentPart)) {
    throw new CollaborationSchemaError('no-main-document-part');
  }
  return materialized.package;
}

// Only an ordinary paragraph's own inline text can reuse the story reader.
// A raw Y.Text may also occur under an OPC Relationship (CT_Relationship,
// ECMA-376 Part 2 §6.5.3.4). A cached relationship projection can hide
// changed XML that a fresh reader must serialize at the next restart.
function storyText(registry: DocumentRegistry, text: Y.Text): boolean {
  const node = text.parent;
  if (!(node instanceof Y.Map) || node.get(INLINE_FIELD) !== text) return false;
  const key = fieldOf(node);
  if (!key || registry.schema.nodes.get(key) !== node) return false;
  const id = asLogicalId(key);
  if (registry.kindOf(id) !== 'paragraph') return false;
  return reachesMainRoot(registry, id);
}

function reachesMainRoot(registry: DocumentRegistry, id: LogicalId): boolean {
  const main = registry.schema.parts.get(registry.mainDocumentPart());
  if (!(main instanceof Y.Map)) return false;
  const root = main.get('rootId');
  if (id === root) return true;
  let at = id;
  for (let depth = 0; depth < registry.limits.maxTreeDepth; depth++) {
    const parent = registry.parentOf(at);
    if (!parent) return false;
    if (parent === root) return true;
    at = parent;
  }
  return false;
}

/**
 * Validate the part Yjs has applied between scheduled exports. While a predecessor waits,
 * other participants can keep typing. Reuse the same incremental reader as a live editor.
 * Only main story text can reuse it. A change to blobs, metadata or placement requires a cold
 * read. A new pending update can affect which records are visible without a Yjs event.
 * Only the first check on a fresh reader can supply a scheduled export.
 * A subsequent check must discard its output.
 * @internal
 */
export function intervalRoomCheck(room: Y.Doc) {
  // Retain the expanded records only for this reader's lifetime. Watch
  // pending updates on the host room, where Yjs queues them before expansion.
  const bridge = needsExpansion(room) ? new RoomBridge(room) : null;
  const ydoc = bridge?.document ?? room;
  const registry = new DocumentRegistry(ydoc);
  const pending = pendingUpdate(room);
  const awaiting = awaitingUpdates(room);
  let blobs: SharedBlobStore;
  let materializer: PackageMaterializer;
  try {
    const failure = roomFailure(ydoc);
    if (failure) throw failure;
    requireInitialized(registry);
    blobs = new SharedBlobStore(ydoc.getMap<Uint8Array>(SHARED_BLOBS_KEY));
    admitSharedState(registry, blobs, ydoc);
    materializer = new PackageMaterializer(registry, blobs);
  } catch (error) {
    registry.destroy();
    bridge?.close();
    throw error;
  }
  let reusable = true;
  const changed = (transaction: Y.Transaction) => {
    if (!reusable) return;
    for (const type of transaction.changed.keys()) {
      // Typing after a split and text undo can also change text identities.
      // The registry tracks every affected paragraph, even indirect readers.
      // Check their locations again below. Keep the stricter pending path.
      if (
        !awaiting &&
        (type === ydoc.share.get(TEXT_MARKS_KEY) || type === ydoc.share.get(TEXT_DELETIONS_KEY))
      )
        continue;
      if (!(type instanceof Y.Text) || !storyText(registry, type)) {
        reusable = false;
        break;
      }
    }
  };
  ydoc.on('afterTransaction', changed);
  return {
    appliesTo: (document: Y.Doc) =>
      reusable &&
      document === room &&
      pendingUpdate(document) === pending &&
      awaitingUpdates(document) === awaiting,
    validate() {
      const failure = roomFailure(ydoc);
      if (failure) throw failure;
      requireInitialized(registry);
      refuseChangedRoom(registry, blobs, ydoc);
      // Check the same writer as a restart. In-memory w:t (CT_Text,
      // ECMA-376 Part 1 §17.3.3.31) can hold characters XML cannot encode.
      // Never publish the bytes while an update waits.
      const pkg = checkedPackage(materializer, blobs);
      // Text can follow a split into a different part. Check the records
      // the reader rebuilt, including those the transaction never touched.
      for (const id of materializer.dirtyLogicalIds()) {
        if (reachesMainRoot(registry, id)) continue;
        reusable = false;
        return readCollaborationDocument(room);
      }
      return writeOoxmlPackage(pkg);
    },
    destroy() {
      ydoc.off('afterTransaction', changed);
      materializer.destroy();
      registry.destroy();
      bridge?.close();
    },
  };
}
