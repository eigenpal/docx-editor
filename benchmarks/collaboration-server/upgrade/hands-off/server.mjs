// One room server of the hands-off upgrade check. It runs inside a directory where one
// build of the packages is installed, never against this repository's sources.
//
//   node server.mjs --port <n> --rooms <dir> --id <server-id> [--hold-ms <n>]
//
import { randomUUID } from 'node:crypto';
import { openSqliteRooms } from './sqlite-rooms.ts';
import { recoverBeforeListen, finishRecovery } from './recover-rooms.ts';
import path from 'node:path';
import { Server } from '@hocuspocus/server';
import {
  COLLABORATION_FORMAT_VERSION,
  collaborationServerExtension,
} from '@docx-editor.dev/pro/collaboration';

function option(name, fallback) {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : fallback;
}

const port = Number(option('--port'));
const rooms = option('--rooms');
const serverId = randomUUID();
const holdMs = option('--hold-ms');
const say = (line) => console.log(JSON.stringify(line));
const recovering = process.env.COLLAB_RECOVER_FORMAT;
if (recovering && recovering !== COLLABORATION_FORMAT_VERSION)
  throw new Error('Wrong recovery build');
const db = openSqliteRooms(
  path.join(rooms, 'rooms.sqlite'),
  serverId,
  COLLABORATION_FORMAT_VERSION,
  !!recovering
);
const previous = option('--previous-server');
if (previous && !recovering)
  await recoverBeforeListen(db, previous, [
    '--port',
    String(port),
    '--rooms',
    rooms,
    ...(holdMs ? ['--hold-ms', holdMs] : []),
    '--recovery-ms',
    option('--recovery-ms', '90000'),
  ]);
const extension = collaborationServerExtension({
  storage: db.storage,
  drainOnStop: !recovering,
  serverId,
  ...(holdMs ? { holdMs: Number(holdMs) } : {}),
  onEvent: (event) => say({ event }),
});
const server = new Server({
  port,
  address: '127.0.0.1',
  quiet: true,
  debounce: 200,
  maxDebounce: 500,
  extensions: [...(previous ? [db.recoveryGuard] : []), extension, db.presence],
});
await server.listen();
if (recovering) {
  await finishRecovery(db, extension, server, Number(option('--recovery-ms', '90000')));
  db.close();
  process.exit(0);
}
say({
  listening: port,
  blocked: db.pendingRooms(),
  format: COLLABORATION_FORMAT_VERSION,
  drains: typeof extension.drain,
});

// No shutdown code here: the Hocuspocus `Server` stops on SIGTERM by itself, as most
// deployments run it. A build with the room upgrade protocol drains first, by itself.
