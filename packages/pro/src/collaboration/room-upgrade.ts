/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The room upgrade protocol: what a client and a room server tell each other when a
 * deployment replaces one collaboration format with a later one.
 *
 * A published release cannot learn a new message. So a release must hold this protocol while
 * it is the earlier side of a format change, which means that it ships one format before the
 * change that uses it. The protocol has three parts, and none of them reads room content, so
 * it does not change when a format does:
 *
 * - **Direction.** A server that refuses a client of another format says which side is
 *   older. The client then knows what to do without a person: load the current app
 *   (`collaboration-client-outdated`), or wait for the deployment to reach the server
 *   (`collaboration-server-outdated`, `room-upgrade-pending`).
 * - **Drain.** Before a server stops, it asks each client to stop editing and to send what it
 *   holds. Each client answers when the server has all of it. The room that the next server
 *   loads, and upgrades when its format is later, then holds every edit that a connected
 *   client made.
 * - **Hold.** A client that drained admits no edit until a server accepts it again. An edit
 *   made in that time could not merge into a room of a later format.
 */
import type { CollaborationFailureCode } from '@docx-editor.dev/core/collaboration';

/**
 * The query parameter in which a client says that it holds the room upgrade protocol. A
 * server then answers a format mismatch with a direction. Without it, the server answers
 * `collaboration-format-mismatch`, which every release reads.
 *
 * @public
 */
export const COLLABORATION_UPGRADE_PARAMETER = 'collaborationUpgrade';

/** The protocol version this build holds. A server reads any value of 1 or more as capable. */
export const UPGRADE_PROTOCOL_VERSION = 1;

/** The stateless message with which a server asks its clients to drain. */
const DRAIN_MESSAGE = 'docx-room-drain';
/** The stateless message with which a client answers that the server holds its edits. */
const DRAINED_MESSAGE = 'docx-room-drained';

/**
 * What a host does about a collaboration failure during a format change.
 *
 * - `reload`: this page runs an earlier app version than the room server. Load the current
 *   version; the page then joins the upgraded room. The session admits no edit meanwhile.
 * - `wait`: the deployment has not reached the room's server, or another server still holds
 *   the room. The provider retries, and the session continues without a person.
 *
 * @public
 */
export type CollaborationUpgradeAction = 'reload' | 'wait';

/**
 * The action for a failure code, or `null` for a code that a format change does not explain.
 *
 * @example
 * ```ts
 * session.subscribeStatus(() => {
 *   const code = session.statusSnapshot().reason?.code;
 *   if (code && collaborationUpgradeActionOf(code) === 'reload') {
 *     // Offer to save pending work before the user reloads the app.
 *     showUpgradePrompt();
 *   }
 * });
 * ```
 *
 * @public
 */
export function collaborationUpgradeActionOf(
  code: CollaborationFailureCode
): CollaborationUpgradeAction | null {
  if (code === 'collaboration-client-outdated') return 'reload';
  return isUpgradeWait(code) ? 'wait' : null;
}

/** Whether a code names an upgrade that completes without this client. */
export function isUpgradeWait(code: CollaborationFailureCode): boolean {
  return code === 'collaboration-server-outdated' || code === 'room-upgrade-pending';
}

/**
 * Whether a session in this status admits an edit. `ready` does. `disconnected` does when
 * the session edits offline, but not during a room upgrade: the next server can be of a
 * later format, which cannot merge an edit made now.
 */
export function admitsEdit(
  snapshot: {
    readonly status: string;
    readonly reason: { readonly code: CollaborationFailureCode } | undefined;
  },
  offlineEditing: boolean
): boolean {
  if (snapshot.status === 'ready') return true;
  if (!offlineEditing || snapshot.status !== 'disconnected') return false;
  return !(snapshot.reason !== undefined && isUpgradeWait(snapshot.reason.code));
}

/** Whether a server reason is one the upgrade protocol sends. */
export function isUpgradeCode(
  reason: string
): reason is
  'collaboration-client-outdated' | 'collaboration-server-outdated' | 'room-upgrade-pending' {
  return (
    reason === 'collaboration-client-outdated' ||
    reason === 'collaboration-server-outdated' ||
    reason === 'room-upgrade-pending'
  );
}

/** The fields of a `docx-collaboration:a.b.c.d` value, or null when it is not one. */
function formatFields(format: unknown): readonly number[] | null {
  if (typeof format !== 'string' || format.length > 128) return null;
  const match = /^docx-collaboration:(\d{1,9})\.(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/.exec(format);
  return match ? match.slice(1).map(Number) : null;
}

/**
 * Compare two collaboration formats: negative when `left` is earlier, 0 when equal, positive
 * when later, and null when either is not a format value. No field of a format ever
 * decreases, so the first field that differs decides.
 */
export function compareCollaborationFormats(left: unknown, right: unknown): number | null {
  const a = formatFields(left);
  const b = formatFields(right);
  if (!a || !b) return null;
  for (let at = 0; at < a.length; at += 1) {
    const difference = a[at]! - b[at]!;
    if (difference !== 0) return difference;
  }
  return 0;
}

/**
 * The refusal for a client of another format. A client that holds the protocol gets the
 * direction. Any other client, or a value that is not a format, gets the code every release
 * reads.
 */
export function formatRefusalOf(
  clientFormat: unknown,
  serverFormat: string,
  capable: boolean
):
  | 'collaboration-format-mismatch'
  | 'collaboration-client-outdated'
  | 'collaboration-server-outdated' {
  const order = capable ? compareCollaborationFormats(clientFormat, serverFormat) : null;
  if (order === null || order === 0) return 'collaboration-format-mismatch';
  return order < 0 ? 'collaboration-client-outdated' : 'collaboration-server-outdated';
}

/** Whether a connection's upgrade parameter names a protocol version of 1 or more. */
export function isUpgradeCapable(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{1,4}$/.test(value)) return false;
  return Number(value) >= 1;
}

/** The message a server broadcasts to start a drain. */
export function drainMessage(drainId: string): string {
  return JSON.stringify({ type: DRAIN_MESSAGE, id: drainId });
}

/** The message a client sends when the server holds every edit it made. */
export function drainedMessage(drainId: string): string {
  return JSON.stringify({ type: DRAINED_MESSAGE, id: drainId });
}

function messageIdOf(payload: unknown, type: string): string | null {
  if (typeof payload !== 'string' || payload.length > 512) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const record = parsed as { readonly type?: unknown; readonly id?: unknown };
  if (record.type !== type) return null;
  return typeof record.id === 'string' && record.id.length > 0 && record.id.length <= 128
    ? record.id
    : null;
}

/** The ID of the drain a stateless payload starts, or null for another message. */
export function drainIdOf(payload: unknown): string | null {
  return messageIdOf(payload, DRAIN_MESSAGE);
}

/** The ID of the drain a stateless payload answers, or null for another message. */
export function drainedIdOf(payload: unknown): string | null {
  return messageIdOf(payload, DRAINED_MESSAGE);
}

/** Server logs only. Never echo arbitrary URL parameters, credentials, or room content. */
export function formatDiagnostic(client: unknown, server: string, code: string): string {
  const participant = formatFields(client) ? String(client) : 'missing or invalid';
  const action =
    code === 'collaboration-client-outdated'
      ? 'Save pending edits and refresh the participant app.'
      : code === 'collaboration-server-outdated'
        ? 'Update the room server. The participant retries automatically.'
        : 'Check the collaborationFormat parameter and deploy compatible builds.';
  return `${code}. Participant ${participant}. Room server ${server}. ${action}`;
}
