/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * `@docx-editor.dev/pro/vue/webrtc` — Vue composable that owns a WebRTC room.
 *
 * Import this subpath only when you use WebRTC. `@docx-editor.dev/pro/vue`
 * does not load a network provider.
 *
 * @packageDocumentation
 * @public
 */

export {
  useWebrtcCollaboration,
  type CollaborationSession,
  type UseWebrtcCollaborationBootstrap,
  type UseWebrtcCollaborationConnectOptions,
  type UseWebrtcCollaborationOptions,
  type UseWebrtcCollaborationReturn,
} from './useWebrtcCollaboration.ts';
export type { CollaborationIdentityUpdate } from '../collaboration/types.ts';
export type { ProLicenseOptions } from '../license.ts';
