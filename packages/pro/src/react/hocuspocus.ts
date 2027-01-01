/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * `@docx-editor.dev/pro/react/hocuspocus` — React hook that owns a Hocuspocus room.
 *
 * Import this subpath only when you use Hocuspocus. `@docx-editor.dev/pro/react`
 * does not load a network provider.
 *
 * @packageDocumentation
 * @public
 */

export {
  useHocuspocusCollaboration,
  type CollaborationSession,
  type UseHocuspocusCollaborationBootstrap,
  type UseHocuspocusCollaborationConnectOptions,
  type UseHocuspocusCollaborationOptions,
  type UseHocuspocusCollaborationReturn,
} from './useHocuspocusCollaboration.ts';
export type { CollaborationIdentityUpdate } from '../collaboration/types.ts';
export type { ProLicenseOptions } from '../license.ts';
