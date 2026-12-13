import path from 'node:path';
import { Server } from '@hocuspocus/server';
import { COLLABORATION_FORMAT_VERSION } from '@docx-editor.dev/pro/collaboration';
import { AGENT_TOKEN, COLLAB_PORT, DATA_DIR, USER_TOKEN, requireRoomId } from './config.ts';
import { reviewRoomExtension } from './stored-room.ts';

const server = new Server({
  port: COLLAB_PORT,
  address: '127.0.0.1',
  debounce: 300,
  async onAuthenticate({ token, documentName }) {
    requireRoomId(documentName);
    if (token !== USER_TOKEN && token !== AGENT_TOKEN) throw new Error('Invalid room token');
    return { role: token === AGENT_TOKEN ? 'agent' : 'human' };
  },
  extensions: [reviewRoomExtension(path.join(DATA_DIR, 'rooms'))],
});
await server.listen();
console.log(`Collaboration format: ${COLLABORATION_FORMAT_VERSION}`);
console.log(`Review collaboration: ws://127.0.0.1:${COLLAB_PORT}`);
