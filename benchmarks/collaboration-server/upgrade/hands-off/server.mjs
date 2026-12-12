// One room server of the hands-off upgrade check. It runs inside a directory where one
// build of the packages is installed, never against this repository's sources.
//
//   node server.mjs --port <n> --rooms <dir> --id <server-id> [--hold-ms <n>]
//
// Rooms are files in <dir>: <room>.ydoc (state), <room>.docx and <room>.digest (export),
// <room>.holder.json (hold), <room>.previous (backup of an upgraded room). The storage
// compares on a conditional save, as a database would with a version column.
//
// It prints one JSON line for each event.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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
const serverId = option('--id', 'server');
const holdMs = Number(option('--hold-ms', '3000'));
const say = (line) => console.log(JSON.stringify(line));
const file = (room, suffix) => path.join(rooms, `${room}.${suffix}`);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const read = (name) => (existsSync(name) ? new Uint8Array(readFileSync(name)) : null);
/** Write through a rename, so a reader never sees half a file. */
function write(name, bytes) {
  writeFileSync(`${name}.tmp`, bytes);
  renameSync(`${name}.tmp`, name);
}

function ownerOf(room) {
  const bytes = read(file(room, 'holder.json'));
  const stored = bytes ? JSON.parse(new TextDecoder().decode(bytes)) : null;
  return stored && stored.until > Date.now() ? stored.serverId : null;
}

const storage = {
  load(room) {
    const state = read(file(room, 'ydoc'));
    if (!state) return null;
    const docx = read(file(room, 'docx'));
    const digest = read(file(room, 'digest'));
    const holder = read(file(room, 'holder.json'));
    return {
      state,
      export: docx && digest ? { docx, stateDigest: new TextDecoder().decode(digest) } : null,
      holder: holder ? JSON.parse(new TextDecoder().decode(holder)) : null,
    };
  },
  save(room, stored, condition) {
    if (condition?.serverId && ownerOf(room) !== condition.serverId) return false;
    if (condition) {
      const current = read(file(room, 'ydoc'));
      if ((current ? sha256(current) : null) !== condition.replaces) return false;
    }
    write(file(room, 'ydoc'), stored.state);
    if (stored.export) {
      write(file(room, 'docx'), stored.export.docx);
      write(file(room, 'digest'), new TextEncoder().encode(stored.export.stateDigest));
    }
    return true;
  },
  hold(room, holder, owner) {
    if (owner !== ownerOf(room)) return false;
    if (holder) write(file(room, 'holder.json'), new TextEncoder().encode(JSON.stringify(holder)));
    else rmSync(file(room, 'holder.json'), { force: true });
  },
  list() {
    return readdirSync(rooms)
      .filter((name) => name.endsWith('.ydoc'))
      .map((name) => name.slice(0, -'.ydoc'.length));
  },
  backUp(room, state) {
    write(file(room, 'previous'), state);
  },
};

const extension = collaborationServerExtension({
  storage,
  serverId,
  holdMs,
  onEvent: (event) => say({ event }),
});
const server = new Server({
  port,
  address: '127.0.0.1',
  quiet: true,
  debounce: 200,
  maxDebounce: 500,
  extensions: [extension],
});
await server.listen();
say({ listening: port, format: COLLABORATION_FORMAT_VERSION, drains: typeof extension.drain });

// No shutdown code here: the Hocuspocus `Server` stops on SIGTERM by itself, as most
// deployments run it. A build with the room upgrade protocol drains first, by itself.
