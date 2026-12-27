/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * `@docx-editor.dev/pro/collaboration` — Yjs replica factories and the module factory.
 *
 * The default entry imports no network provider. Import
 * `@docx-editor.dev/pro/collaboration/webrtc` for the WebRTC wrapper and
 * `@docx-editor.dev/pro/collaboration/hocuspocus` for the Hocuspocus wrapper.
 *
 * @packageDocumentation
 * @public
 */

export { collaborationModule, type CollaborationModuleOptions } from './collaboration-module.ts';
export type {
  CollaborationBootstrap,
  CollaborationHandle,
  CollaborationIdentityUpdate,
  CollaborationSession,
} from './types.ts';
export {
  createDocumentCollaboration,
  readCollaborationDocument,
  type CreateDocumentCollaborationOptions,
  type DocumentCollaborationHandle,
  type DocumentCollaborationSession,
} from './document-session.ts';
export {
  createServerCollaboration,
  type ServerCollaborationResult,
} from './server-collaboration.ts';
export {
  createCollaborationState,
  prepareCollaborationServerDocument,
  type CreateCollaborationStateOptions,
} from './server-document.ts';
export {
  checkCollaborationRoomGeneration,
  compactCollaborationState,
  readCollaborationRoomGeneration,
  type CollaborationRoomGatePayload,
  type CompactCollaborationStateOptions,
} from './room-generation.ts';
export {
  collaborationMigrationNeed,
  migrateCollaborationRoom,
  type CollaborationMigration,
  type CollaborationMigrationCheck,
  type CollaborationMigrationDifference,
  type CollaborationMigrationPosition,
  type CollaborationMigrationNeed,
  type CollaborationMigrationReport,
  type MigrateCollaborationRoomOptions,
} from './room-migration.ts';
export {
  collaborationServerExtension,
  type CollaborationBackfillResult,
  type CollaborationDrainResult,
  type CollaborationRoomExport,
  type CollaborationRoomHolder,
  type CollaborationRoomSaveCondition,
  type CollaborationRoomStorage,
  type CollaborationRoomUpgradeRefusal,
  type CollaborationServerConnection,
  type CollaborationServerEvent,
  type CollaborationServerExtension,
  type CollaborationServerInstance,
  type CollaborationServerLoad,
  type CollaborationServerOptions,
  type CollaborationServerSocket,
  type CollaborationServerStore,
  type CreateCollaborationRoomRequest,
  type StoredCollaborationRoom,
} from './collaboration-server.ts';
export { COLLABORATION_FORMAT_PARAMETER } from './format-parameter.ts';
export {
  COLLABORATION_UPGRADE_PARAMETER,
  collaborationUpgradeActionOf,
  type CollaborationUpgradeAction,
} from './room-upgrade.ts';
export {
  readCollaborationResourceUsage,
  type CollaborationResourceUsage,
} from './resource-usage.ts';
export type {
  CollaborationResourceLimit,
  CollaborationResourcePressure,
  CollaborationResourcePressureOptions,
} from './resource-pressure.ts';
export { CollaborationSchemaError } from './errors.ts';
export {
  CollaborationUndoGroupError,
  type CollaborationUndoGroup,
  type CollaborationUndoGroupErrorCode,
} from './document-undo-group.ts';
export {
  DOCUMENT_COLLABORATION_VERSIONS,
  assertDocumentCollaborationCompatibility,
  type DocumentCollaborationVersions,
} from './document-compatibility.ts';
export {
  COLLABORATION_FORMAT_VERSION,
  assertCollaborationFormatCompatibility,
  readCollaborationFormatVersion,
} from './document-format.ts';

export {
  PROTOCOL_VERSION,
  SCHEMA_VERSION,
  MAX_BASELINE_BYTES,
  type TextCollaborationSession,
} from './legacy-compatibility.ts';
