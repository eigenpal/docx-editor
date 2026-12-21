// Export every saved room as a `.docx`, the first step of a room migration.
//
// Run it with the build that created the rooms: only that build can read their format. It
// uses the installed build's reader and prepares the room when that build supports it.
// Copy this file and `room-files.ts` into a project where the earlier build is installed.
// Then run `migrate-rooms.ts` with the new build.
//
// Beside each export it writes the SHA-256 of the state it was exported from. The migration
// refuses a room whose state changed since. The digest cannot detect unapplied updates.

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import * as Y from 'yjs';
import * as collaboration from '@docx-editor.dev/pro/collaboration';
import { DATA_DIR, ROOM_ID, stateDigest, writeAtomically } from './room-files.ts';

const USAGE = `Usage: node server/export-rooms.ts [options]

Exports every saved room as <room>.migration.docx, with the SHA-256 of its state
in <room>.migration.sha256. Run it with the build that created the rooms, while
the server is stopped. Running it again replaces earlier exports.

Options:
  --check            Check the rooms without writing exports or digests.
  --data-dir <dir>   The directory that holds the rooms. Default: server/.data
  --help             Show this help.

Exit status: 0 when every room passed, 1 otherwise, and 2 for invalid
options.`;

let options;
try {
  options = parseArgs({
    strict: true,
    options: {
      'data-dir': { type: 'string', default: DATA_DIR },
      check: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  }).values;
} catch (error) {
  console.error(`${(error as Error).message}\n\n${USAGE}`);
  process.exit(2);
}
if (options.help) {
  console.log(USAGE);
  process.exit(0);
}

const directory = path.resolve(options['data-dir']);
const action = options.check ? 'checked' : 'exported';
let passed = 0;
let failed = 0;
const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
  console.error(
    `Cannot read room directory ${directory} (${error.code ?? 'unknown error'}). ` +
      'Set --data-dir to the stopped server’s existing data directory and check read permissions.'
  );
  process.exit(1);
});
for (const name of names.sort()) {
  const room = name.endsWith('.ydoc') ? name.slice(0, -'.ydoc'.length) : null;
  if (!room || !ROOM_ID.test(room)) continue;
  const document = new Y.Doc();
  let stop: (() => void) | undefined;
  try {
    const state = new Uint8Array(await readFile(path.join(directory, name)));
    // Older builds such as 2.27.0 have no server preparation hook.
    if (
      'prepareCollaborationServerDocument' in collaboration &&
      typeof collaboration.prepareCollaborationServerDocument === 'function'
    ) {
      stop = collaboration.prepareCollaborationServerDocument(document);
    }
    Y.applyUpdate(document, state);
    // Use the previous build. Its public reader can export only the applied
    // content. A deletion alone can wait without any pending insertion.
    if (document.store.pendingStructs !== null || document.store.pendingDs !== null) {
      throw new Error(
        'The room has missing updates. Stop all writers. Back up the room and its last complete export. ' +
          'Recover the missing updates on an isolated copy with a compatible server that preserves pending edits. ' +
          'Run --check again.'
      );
    }
    const docx = collaboration.readCollaborationDocument(document);
    if (!options.check) {
      await writeAtomically(path.join(directory, `${room}.migration.docx`), docx);
      await writeAtomically(
        path.join(directory, `${room}.migration.sha256`),
        new TextEncoder().encode(stateDigest(state))
      );
    }
    passed += 1;
    console.log(`${room}: ${action}`);
  } catch (error) {
    failed += 1;
    console.error(
      `${room}: could not ${options.check ? 'check' : 'export'}: ${(error as Error).message}`
    );
  } finally {
    stop?.();
    document.destroy();
  }
}
console.log(`${passed + failed} rooms: ${passed} ${action}, ${failed} failed`);
process.exitCode = failed > 0 ? 1 : 0;
