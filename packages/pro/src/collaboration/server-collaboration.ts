/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A static import: `import()` in the CommonJS build would load a second copy of the engine.
import {
  createReplicaAutomationHost,
  type AutomationHost,
  type ServerAutomationHostOptions,
  type ServerAutomationHostResult,
} from '@docx-editor.dev/core/automation';
import { createDocumentReplica } from './document-replica.ts';
import {
  createSession,
  type CreateDocumentCollaborationOptions,
  type DocumentCollaborationSession,
} from './document-session.ts';

/** A live automation replica or the bounded reader's refusal. @public */
export type ServerCollaborationResult =
  | {
      readonly ok: true;
      readonly host: AutomationHost;
      readonly session: DocumentCollaborationSession;
      destroy(): void;
    }
  | Extract<ServerAutomationHostResult, { ok: false }>;

/**
 * Open a room for server automation. This uses the same reader limits as
 * `createServerAutomationHost` and keeps the room's revision IDs.
 * Room admission errors throw as in {@link createDocumentCollaboration}.
 * Call `destroy()` to release both the host and session. You own the Y.Doc and Awareness.
 * @public
 */
export async function createServerCollaboration(
  options: CreateDocumentCollaborationOptions,
  hostOptions: Omit<ServerAutomationHostOptions, 'collaborationModel'> = {}
): Promise<ServerCollaborationResult> {
  const replica = await createDocumentReplica(options, createSession, (pkg) => () => pkg);
  try {
    const opened = createReplicaAutomationHost(replica.document, {
      ...hostOptions,
      collaborationModel: { session: replica.session },
    });
    if (!opened.ok) {
      replica.destroy();
      return opened;
    }
    return {
      ok: true,
      host: opened.host,
      session: replica.session,
      destroy() {
        try {
          opened.host.dispose();
        } finally {
          replica.destroy();
        }
      },
    };
  } catch (error) {
    replica.destroy();
    throw error;
  }
}
