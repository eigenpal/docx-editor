/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The WebRTC provider removes this replica's presence when it disconnects. A reconnect must
// publish it again, or peers never see this participant until a reload.

import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  createCollaborationRoomId,
  createWebrtcCollaboration,
  type WebrtcCollaborationHandle,
} from '../webrtc.ts';

const SAMPLE = new Uint8Array(
  readFileSync(resolve(import.meta.dir, '../../../../../examples/vite/public/sample.docx'))
);
const handles: WebrtcCollaborationHandle[] = [];
afterEach(() => {
  for (const handle of handles.splice(0)) handle.destroy();
});

test('a provider reconnect publishes the presence again', async () => {
  const handle = await createWebrtcCollaboration({
    roomId: createCollaborationRoomId(),
    identity: { actorId: 'actor-b', name: 'Blake' },
    bootstrap: { kind: 'create', document: SAMPLE },
    signaling: [],
  });
  handles.push(handle);
  const names = () => handle.session.participants().map((participant) => participant.name);
  expect(names()).toEqual(['Blake']);
  const statuses: string[] = [];
  handle.session.subscribeStatus((status) => statuses.push(status));

  handle.provider.disconnect();
  expect(names()).toEqual([]);
  expect(statuses).toEqual(['disconnected']);

  // The room sends each awareness update to its peers while it is connected. `connect()`
  // attaches the room's update handler and sets `bcconnected` before it reports the status.
  const sent: (readonly number[])[] = [];
  handle.provider.awareness.on(
    'update',
    ({ added, updated }: { added: number[]; updated: number[] }) => {
      if (handle.provider.room?.bcconnected) sent.push([...added, ...updated]);
    }
  );
  handle.provider.connect();
  expect(names()).toEqual(['Blake']);
  expect(sent.flat()).toContain(handle.ydoc.clientID);
  expect(statuses).toEqual(['disconnected', 'ready']);
});
