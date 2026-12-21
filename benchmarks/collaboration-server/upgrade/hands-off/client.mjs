// One participant of the hands-off upgrade check, without a browser. It runs inside a
// directory where one build of the packages is installed.
//
//   node client.mjs --url <ws-url> --room <id> --name <name> --mode create|join|read
//     [--fixture <docx>] [--prefix <letter>] [--interval <ms>] [--timeout <ms>] [--confirm-edits]
//
// `create` and `join` type one token at a time at the start of the first paragraph, such as
// `a17;`. The participant asks the session first, as an editor does, so a token that the
// session refuses is never typed. `read` joins, prints the document text, and exits.
//
// The process does what a host application does, with no person: when the session says that
// this app version is older than the room server, it exits with status 42. The check then
// starts the participant again from the other build, as a page reload loads the current app.
// On SIGTERM it prints the tokens it typed. In the rollback check it also waits
// for the server to confirm those edits before it exits.

import { readFileSync } from 'node:fs';
import { confirmEdits } from './client-sync.mjs';
import { strFromU8, unzipSync } from 'fflate';
import * as collaboration from '@docx-editor.dev/pro/collaboration';
import { createHocuspocusCollaboration } from '@docx-editor.dev/pro/collaboration/hocuspocus';
import { createCollaborationDocumentPort } from '@docx-editor.dev/core/collaboration/replication';
import {
  normalizeParagraphIdentity,
  readOoxmlPackage,
  TreePackageStore,
} from '@docx-editor.dev/core/store';

function option(name, fallback) {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : fallback;
}

const BODY = { kind: 'body' };
const say = (line) => console.log(JSON.stringify(line));
const mode = option('--mode', 'join');
const name = option('--name', 'participant');
const prefix = option('--prefix', 'x');
const interval = Number(option('--interval', '25'));
const timeoutMs = Number(option('--timeout', '30000'));
const roomId = option('--room');

/** What a host does about a failure code, from the build when it has the upgrade protocol. */
function actionOf(code) {
  if (typeof collaboration.collaborationUpgradeActionOf === 'function') {
    return collaboration.collaborationUpgradeActionOf(code);
  }
  return null;
}

const textOf = (docx) =>
  [...strFromU8(unzipSync(docx)['word/document.xml']).matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)]
    .map((match) => match[1])
    .join('');

let room;
try {
  room = await createHocuspocusCollaboration({
    url: option('--url'),
    roomId,
    identity: { actorId: `${name}-actor`, name },
    bootstrap:
      mode === 'create'
        ? { kind: 'create', document: new Uint8Array(readFileSync(option('--fixture'))) }
        : { kind: 'join' },
    syncedTimeoutMs: timeoutMs,
  });
} catch (error) {
  say({
    joinFailed: error?.code ?? String(error),
    action: error?.code ? actionOf(error.code) : null,
  });
  process.exit(error?.code && actionOf(error.code) === 'reload' ? 42 : 1);
}

if (mode === 'read') {
  say({ text: textOf(collaboration.readCollaborationDocument(room.ydoc)) });
  room.destroy();
  process.exit(0);
}

const loaded = readOoxmlPackage(room.document);
if (!loaded.ok) throw new Error(loaded.reason);
const main = loaded.package.parts.get(loaded.package.mainDocumentPart);
const store = new TreePackageStore(loaded.package, normalizeParagraphIdentity(main));
const port = createCollaborationDocumentPort(store, { documentId: roomId });
room.session.attach(port);

const firstParagraph = () => {
  let found = null;
  const visit = (node) => {
    if (found || node.kind === 'textValue') return;
    if (node.kind === 'paragraph') {
      found = node.id;
      return;
    }
    for (const child of node.children) visit(child);
  };
  visit(store.bodyStore().part.root);
  return found;
};

const typed = [];
let refused = 0;
let count = 0;
say({ joined: true, format: collaboration.COLLABORATION_FORMAT_VERSION });

const finish = (status, extra = {}) => {
  clearInterval(timer);
  say({ done: true, typed, refused, ...extra });
  process.exit(status);
};

room.session.subscribeStatus(() => {
  const snapshot = room.session.statusSnapshot();
  const code = snapshot.reason?.code;
  say({ status: snapshot.status, code: code ?? null });
  // The host's whole part in an upgrade: load the current app when the session says so.
  if (code && actionOf(code) === 'reload') finish(42, { reload: code });
});

const timer = setInterval(() => {
  const token = `${prefix}${count};`;
  const op = { op: 'insertText', paragraphId: firstParagraph(), offset: 0, text: token };
  // An editor asks the session before each edit. A refused edit is never made.
  const gate = room.session.gateOperations([op], BODY);
  if (gate !== null) {
    refused += 1;
    return;
  }
  try {
    store.transact(BODY, (context) => context.apply(op));
    port.flushPendingJournals();
    typed.push(token);
    count += 1;
    if (count % 10 === 0) say({ typedCount: count });
  } catch (error) {
    refused += 1;
  }
}, interval);

process.once('SIGTERM', async () => {
  clearInterval(timer);
  if (process.argv.includes('--confirm-edits')) {
    // The rollback server stays online. An offline participant can reconnect.
    const confirmed = await confirmEdits(room, 15_000);
    finish(confirmed ? 0 : 1, { confirmed });
    return;
  }
  // Other scenarios can stop the participant after its server has drained and exited.
  setTimeout(() => finish(0), 400);
});
