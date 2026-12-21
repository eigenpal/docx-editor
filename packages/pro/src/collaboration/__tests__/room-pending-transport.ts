/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { Hocuspocus } from '@hocuspocus/server';
import {
  collaborationServerExtension,
  type CollaborationRoomStorage,
} from '../collaboration-server.ts';

export async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** A Hocuspocus room server over Bun, as `collaboration-server-rooms.test.ts` runs one. */
export function startServer(
  storage: CollaborationRoomStorage,
  roomName: string,
  beforeUnloadDocument?: () => Promise<void>,
  register: 'host' | 'onConfigure' = 'host'
) {
  const configured = Promise.withResolvers<void>();
  const hocuspocus = new Hocuspocus({
    extensions: [collaborationServerExtension({ storage, backfillExports: false })],
    ...(register === 'host' && beforeUnloadDocument && { beforeUnloadDocument }),
    async onConfigure({ configuration }) {
      if (register === 'onConfigure' && beforeUnloadDocument) {
        configuration.extensions.push({ extensionName: 'host-audit', beforeUnloadDocument });
      }
      configured.resolve();
    },
    quiet: true,
    debounce: 50,
    maxDebounce: 200,
  });
  type Socket = { request: Request; connection?: ReturnType<Hocuspocus['handleConnection']> };
  const server = Bun.serve<Socket>({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request, bun) {
      return bun.upgrade(request, { data: { request } }) ? undefined : new Response('ok');
    },
    websocket: {
      open(socket) {
        socket.data.connection = hocuspocus.handleConnection(
          socket as never,
          socket.data.request as never
        );
      },
      message(socket, message) {
        socket.data.connection?.handleMessage(
          typeof message === 'string' ? new TextEncoder().encode(message) : new Uint8Array(message)
        );
      },
      close(socket, code, reason) {
        socket.data.connection?.handleClose({ code, reason });
      },
    },
  });
  return {
    configured: configured.promise,
    url: `ws://127.0.0.1:${server.port}`,
    room: () => hocuspocus.documents.get(roomName),
    async stop() {
      hocuspocus.closeConnections();
      await server.stop(true);
    },
  };
}
