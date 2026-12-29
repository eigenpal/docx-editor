/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Starting a full-document replica: validate the options, initialize or join shared state,
// materialize the package, and hand the parts to the session. Split out of
// `document-session.ts`, which owns the session class and passes its constructor in.

import type * as Y from 'yjs';
import type { Awareness } from 'y-protocols/awareness';
import type { OoxmlPackage } from '@docx-editor.dev/core/store';
import type { CollaborationIdentity } from '@docx-editor.dev/core/collaboration';
import { RoomBridge } from './compact/bridge.ts';
import { isHostClient } from './compact/layout.ts';
import { DocumentRegistry, PackageMaterializer } from './document/index.ts';
import { attachWatchdogDelay } from './document-session-watchdog.ts';
import { SHARED_BLOBS_KEY, SharedBlobStore } from './shared-blob-store.ts';
import {
  initializeSharedState,
  nextBootstrapTask,
  refuseChangedRoom,
} from './document-bootstrap.ts';
import { LogicalIdentityMap } from './document-identity.ts';
import { sessionIdentity, validateDocumentId, validateIdentity } from './document-awareness.ts';
import { CollaborationSchemaError } from './errors.ts';
import type { DocumentCollaborationSession } from './document-session-contract.ts';
import type { CreateDocumentCollaborationOptions } from './document-session-options.ts';

/** The session an editor can open a document from. */
type OpeningSession = DocumentCollaborationSession & { openingPackage(): OoxmlPackage };

type Replica<T> = {
  readonly document: T;
  readonly session: DocumentCollaborationSession;
  destroy(): void;
};

/** What a session is built from, once shared state forms a document. */
export interface DocumentSessionParts {
  readonly ydoc: Y.Doc;
  readonly awareness: Awareness;
  readonly documentId: string;
  readonly sessionId: string;
  readonly identity: CollaborationIdentity;
  readonly registry: DocumentRegistry;
  readonly materializer: PackageMaterializer;
  readonly identityMap: LogicalIdentityMap;
  readonly blobs: SharedBlobStore;
  readonly attachWatchdogMs: number;
  readonly offlineEditing: boolean;
  /** The package shared state formed at the join. */
  readonly joined: OoxmlPackage;
}

/** Builds the session from its parts. */
export type CreateDocumentSession = (parts: DocumentSessionParts) => OpeningSession;

/**
 * Checks the package of a joined room, and answers how `document` reads it. A throw refuses
 * the join. The reader runs each time a host reads `document`.
 */
export type PrepareDocument<T> = (pkg: OoxmlPackage) => (session: OpeningSession) => T;

/** See `createDocumentCollaboration`, which documents the refusals. */
export async function createDocumentReplica<T>(
  options: CreateDocumentCollaborationOptions,
  createSession: CreateDocumentSession,
  prepare: PrepareDocument<T>
): Promise<Replica<T>> {
  if (!isHostClient(options.ydoc.clientID)) {
    throw new RangeError('ydoc.clientID must be an integer from 0 to 2 ** 32 - 1');
  }
  // The session works on a document of its own; the bridge carries changes to and from the room.
  const bridge = new RoomBridge(options.ydoc);
  try {
    const handle = await startDocumentReplica(
      { ...options, ydoc: bridge.document },
      createSession,
      prepare
    );
    handle.session.subscribeStatus((status) => {
      if (status === 'destroyed') bridge.close();
    });
    return handle;
  } catch (error) {
    bridge.close();
    throw error;
  }
}

async function startDocumentReplica<T>(
  options: CreateDocumentCollaborationOptions,
  createSession: CreateDocumentSession,
  prepare: PrepareDocument<T>
): Promise<Replica<T>> {
  const attachWatchdogMs = attachWatchdogDelay(options);
  const documentId = validateDocumentId(options.documentId);
  const sessionId = sessionIdentity(options.sessionId);
  const identity = validateIdentity(options.identity);
  const registry = new DocumentRegistry(options.ydoc);
  // A bootstrap that refuses must not leave this registry observing the caller's document:
  // the caller keeps `ydoc` (a retry, a different room), and a leaked observer taxes every
  // later transaction. On success the session owns the registry and detaches it on destroy.
  try {
    return await bootstrapDocumentReplica(
      options,
      { attachWatchdogMs, documentId, sessionId, identity, registry },
      createSession,
      prepare
    );
  } catch (error) {
    registry.destroy();
    throw error;
  }
}

/** The abort signal of a bootstrap that takes one. */
function signalOf(options: CreateDocumentCollaborationOptions): AbortSignal | undefined {
  return 'signal' in options.bootstrap ? options.bootstrap.signal : undefined;
}

interface DocumentReplicaContext {
  readonly attachWatchdogMs: number;
  readonly documentId: string;
  readonly sessionId: string;
  readonly identity: CollaborationIdentity;
  readonly registry: DocumentRegistry;
}

async function bootstrapDocumentReplica<T>(
  options: CreateDocumentCollaborationOptions,
  context: DocumentReplicaContext,
  createSession: CreateDocumentSession,
  prepare: PrepareDocument<T>
): Promise<Replica<T>> {
  const { attachWatchdogMs, documentId, sessionId, identity, registry } = context;
  // A run, text element or wrapper lives in its paragraph's shared text, not as a record.
  const identityMap = new LogicalIdentityMap(
    (logicalId) => registry.hasNode(logicalId) || registry.inline.owner(logicalId) !== null
  );
  const blobs = new SharedBlobStore(options.ydoc.getMap<Uint8Array>(SHARED_BLOBS_KEY));

  await initializeSharedState(options, registry, blobs, documentId);
  // Admitting the room, materializing the package, and checking it are separate tasks
  // (`nextBootstrapTask`), so a long document does not freeze the page while a replica joins.
  await nextBootstrapTask(signalOf(options));

  const materializer = new PackageMaterializer(registry, blobs);
  // Any throw between here and the return leaks the materializer's observers on the
  // caller's document — `current()` can throw on hostile shared state, and the refusals
  // below throw by design — so the whole tail hands the materializer back on the way out.
  // On success, ownership passes to the session, which detaches it on destroy.
  try {
    const materialized = materializer.current();
    const poisoned = blobs.poisonedDigest();
    if (poisoned) {
      // A blob that does not hash to its key reads downstream as a blob that is not there.
      // Say which it was, so a poisoned room is not reported as a truncated one.
      throw new CollaborationSchemaError('blob-digest-mismatch', poisoned);
    }
    if (!materialized.ok) {
      throw new CollaborationSchemaError(materialized.code);
    }
    await nextBootstrapTask(signalOf(options));
    // Prepare before the session owns the observers. If preparation fails, clean up here.
    const readDocument = prepare(materialized.package);
    // The room can have changed during the tasks: refuse it as the admission did.
    refuseChangedRoom(registry, blobs, options.ydoc);
    const session = createSession({
      ydoc: options.ydoc,
      awareness: options.awareness,
      documentId,
      sessionId,
      identity,
      registry,
      materializer,
      identityMap,
      blobs,
      attachWatchdogMs,
      offlineEditing: options.offlineEditing !== false,
      joined: materialized.package,
    });
    return Object.freeze({
      get document() {
        return readDocument(session);
      },
      session,
      destroy: () => session.destroy(),
    });
  } catch (error) {
    materializer.destroy();
    throw error;
  }
}
