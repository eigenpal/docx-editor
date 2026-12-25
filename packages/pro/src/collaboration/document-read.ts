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
import { DocumentRegistry, PackageMaterializer } from './document/index.ts';
import { admitSharedState, refuseChangedRoom } from './document-bootstrap.ts';
import { awaitingUpdates, fieldOf, pendingUpdate } from './document/yjs-items.ts';
import { asLogicalId, type LogicalId } from './document/identity.ts';
import { INLINE_FIELD } from './document/paragraph-text.ts';
import { TEXT_MARKS_KEY } from './document/paragraph-text-marks.ts';
import { TEXT_DELETIONS_KEY } from './document/paragraph-text-deletions.ts';
import { SHARED_BLOBS_KEY, SharedBlobStore } from './shared-blob-store.ts';
import { CollaborationSchemaError } from './errors.ts';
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
 * `materialize-dropped-content`, `no-main-document-part`, or a limit code.
 * @public
 */
export function readCollaborationDocument(ydoc: Y.Doc): Uint8Array {
  return readRoomDocument(ydoc, writeOoxmlPackage);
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
  return readRoomDocument(ydoc, writeOoxmlPackageKeepingRevisionIds);
}

function readRoomDocument(ydoc: Y.Doc, write: (pkg: OoxmlPackage) => Uint8Array): Uint8Array {
  const registry = new DocumentRegistry(ydoc);
  let materializer: PackageMaterializer | null = null;
  // Owned here, so released here — whether the read succeeded or refused. This runs once per
  // export on a document that lives as long as the room, so a leaked observer would make
  // every later transaction in the room pay for every export ever taken from it.
  try {
    requireInitialized(registry);
    // An export reads the room as a joining peer does.
    const blobs = new SharedBlobStore(ydoc.getMap<Uint8Array>(SHARED_BLOBS_KEY));
    admitSharedState(registry, blobs, ydoc);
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
export function intervalRoomCheck(ydoc: Y.Doc) {
  const registry = new DocumentRegistry(ydoc);
  const pending = pendingUpdate(ydoc);
  const awaiting = awaitingUpdates(ydoc);
  let blobs: SharedBlobStore;
  let materializer: PackageMaterializer;
  try {
    requireInitialized(registry);
    blobs = new SharedBlobStore(ydoc.getMap<Uint8Array>(SHARED_BLOBS_KEY));
    admitSharedState(registry, blobs, ydoc);
    materializer = new PackageMaterializer(registry, blobs);
  } catch (error) {
    registry.destroy();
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
      document === ydoc &&
      pendingUpdate(document) === pending &&
      awaitingUpdates(document) === awaiting,
    validate() {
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
        return readCollaborationDocument(ydoc);
      }
      return writeOoxmlPackage(pkg);
    },
    destroy() {
      ydoc.off('afterTransaction', changed);
      materializer.destroy();
      registry.destroy();
    },
  };
}
