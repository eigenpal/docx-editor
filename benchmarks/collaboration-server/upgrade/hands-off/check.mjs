#!/usr/bin/env node
// Hands-off upgrade check: a deployment replaces one collaboration format with a later one,
// with live rooms and connected participants, and no person does anything.
//
// It runs two builds of the packages side by side, each from its packed tarballs and in its
// own directory, as two deployments do:
//
//   node check.mjs --earlier <dir> --later <dir> [--only <scenario>] [--keep]
//
// --earlier  a directory with the `.tgz` files of core and pro of the earlier format
// --later    the same for the later format
// --only     run one scenario: drain, clients-first, overlap, cold-rooms, crash, or
//            same-format, for two builds of one format
// --keep     keep the working directory and print where it is
//
// Each participant types tokens such as `a17;` and records each one that its session
// admitted. A scenario passes when the upgraded room holds every admitted token.

import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../../../..');
const here = import.meta.dirname;
const FIXTURE = path.join(root, 'examples/vite/public/sample.docx');

function option(name) {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const roomName = (label) => `${label}-0123456789abcdef0123456789abcdef`.slice(0, 48);

/** Install one build from its tarballs, with the server and the participant scripts. */
function install(work, label, tarballs) {
  const directory = path.join(work, label);
  mkdirSync(directory);
  writeFileSync(path.join(directory, 'package.json'), '{"private":true,"type":"module"}\n');
  const packed = readdirSync(tarballs)
    .filter((name) => name.endsWith('.tgz'))
    .map((name) => path.join(tarballs, name));
  if (packed.length < 2) throw new Error(`${tarballs} needs the core and pro tarballs`);
  const result = spawnSync(
    'npm',
    [
      'install',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--legacy-peer-deps',
      ...packed,
      'yjs@^13.6.32',
      'y-protocols@^1.0.7',
      '@hocuspocus/server@4.9.0',
      '@hocuspocus/provider@4.9.0',
      'fflate@^0.8.2',
    ],
    { cwd: directory, stdio: ['ignore', 'ignore', 'inherit'] }
  );
  if (result.status !== 0) throw new Error(`npm install failed in ${directory}`);
  for (const script of ['server.mjs', 'client.mjs']) {
    cpSync(path.join(here, script), path.join(directory, script));
  }
  return directory;
}

/** A child process whose JSON lines the check reads. */
function start(directory, script, args, label) {
  const child = spawn('node', [script, ...args], {
    cwd: directory,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const lines = [];
  const waiters = [];
  let buffer = '';
  let errors = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      const text = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      try {
        lines.push(JSON.parse(text));
      } catch {
        // Not a line of the protocol.
      }
      for (const waiter of [...waiters]) waiter();
    }
  });
  child.stderr.on('data', (chunk) => {
    errors += chunk;
  });
  const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  let exitCode;
  void exited.then((code) => {
    exitCode = code;
    for (const waiter of [...waiters]) waiter();
  });
  const handle = {
    label,
    lines,
    exited,
    kill: (signal = 'SIGTERM') => child.kill(signal),
    /** The first line that matches, or a failure after `ms`. */
    line(match, what, ms = 30_000) {
      return new Promise((resolve, reject) => {
        let seen = 0;
        const timer = setTimeout(() => {
          waiters.splice(waiters.indexOf(check), 1);
          reject(
            new Error(
              `${label}: timed out waiting for ${what}\n${lines
                .slice(-8)
                .map((line) => JSON.stringify(line))
                .join('\n')}\n${errors.slice(-800)}`
            )
          );
        }, ms);
        const check = () => {
          for (; seen < lines.length; seen += 1) {
            if (!match(lines[seen])) continue;
            clearTimeout(timer);
            waiters.splice(waiters.indexOf(check), 1);
            resolve(lines[seen]);
            return;
          }
          if (exitCode !== undefined) {
            clearTimeout(timer);
            waiters.splice(waiters.indexOf(check), 1);
            reject(new Error(`${label}: exited with ${exitCode} before ${what}\n${errors.slice(-800)}`));
          }
        };
        waiters.push(check);
        check();
      });
    },
    events: (type) => lines.filter((line) => line.event?.type === type).map((line) => line.event),
  };
  running.add(handle);
  void exited.then(() => running.delete(handle));
  return handle;
}

const running = new Set();

async function startServer(directory, port, rooms, id, holdMs = 3000) {
  const server = start(
    directory,
    'server.mjs',
    ['--port', String(port), '--rooms', rooms, '--id', id, '--hold-ms', String(holdMs)],
    `server ${id}`
  );
  await server.line((line) => line.listening === port, 'the server to listen');
  return server;
}

function startClient(directory, port, room, name, mode, extra = []) {
  return start(
    directory,
    'client.mjs',
    [
      '--url',
      `ws://127.0.0.1:${port}`,
      '--room',
      room,
      '--name',
      name,
      '--mode',
      mode,
      '--fixture',
      FIXTURE,
      ...extra,
    ],
    `participant ${name}`
  );
}

/** Stop a server as a deployment does, and return what its drain reported. */
async function stop(server) {
  server.kill('SIGTERM');
  await server.exited;
  return server.events('rooms-drained').at(-1) ?? null;
}

/** The tokens a participant typed, once it ended. */
async function tokensOf(client) {
  const done = await client.line((line) => line.done === true, 'the participant to end');
  return done;
}

/** The text of a room, as a participant of `directory`'s build reads it. */
async function readRoom(directory, port, room) {
  const reader = startClient(directory, port, room, 'reader', 'read', ['--timeout', '20000']);
  const line = await reader.line((entry) => typeof entry.text === 'string', 'the room text');
  await reader.exited;
  return line.text;
}

/** Wait until storage holds the room with an export. */
async function stored(rooms, room) {
  const deadline = Date.now() + 15_000;
  while (!existsSync(path.join(rooms, `${room}.digest`))) {
    if (Date.now() > deadline) throw new Error(`${room} was not stored`);
    await sleep(50);
  }
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function expectTokens(text, tokens, who) {
  const missing = tokens.filter((token) => !text.includes(token));
  expect(
    missing.length === 0,
    `${who}: ${missing.length} of ${tokens.length} admitted tokens are not in the room: ${missing.slice(0, 5).join(' ')}`
  );
}

const scenarios = {
  /**
   * Servers first. The earlier server drains and stops, and a later server takes its port.
   * The earlier participants reload by themselves, and the room upgrades when one returns.
   */
  async drain({ earlier, later, work }) {
    const rooms = path.join(work, 'rooms-drain');
    mkdirSync(rooms);
    const port = await freePort();
    const room = roomName('drain');
    const first = await startServer(earlier, port, rooms, 'earlier-1');
    const alice = startClient(earlier, port, room, 'alice', 'create', ['--prefix', 'a']);
    await alice.line((line) => line.joined, 'alice to create the room');
    const bob = startClient(earlier, port, room, 'bob', 'join', ['--prefix', 'b']);
    await bob.line((line) => line.joined, 'bob to join');
    await alice.line((line) => line.typedCount >= 30, 'alice to type');
    await bob.line((line) => line.typedCount >= 30, 'bob to type');

    // The deployment: no pause, no export job, no message to the participants.
    const drained = await stop(first);
    expect(drained?.asked === 2 && drained.answered === 2, `drain: ${JSON.stringify(drained)}`);
    const second = await startServer(later, port, rooms, 'later-1');
    const [aliceEnd, bobEnd] = await Promise.all([tokensOf(alice), tokensOf(bob)]);
    expect((await alice.exited) === 42 && (await bob.exited) === 42, 'participants did not reload');
    expect(aliceEnd.reload === 'collaboration-client-outdated', 'alice: no direction');

    // The reload: the same people, with the app of the later deployment.
    const alice2 = startClient(later, port, room, 'alice', 'join', ['--prefix', 'c']);
    await alice2.line((line) => line.joined, 'alice to join the upgraded room');
    const bob2 = startClient(later, port, room, 'bob', 'join', ['--prefix', 'd']);
    await bob2.line((line) => line.joined, 'bob to join the upgraded room');
    await alice2.line((line) => line.typedCount >= 20, 'alice to type again');
    await bob2.line((line) => line.typedCount >= 20, 'bob to type again');
    alice2.kill();
    bob2.kill();
    const [alice2End, bob2End] = await Promise.all([tokensOf(alice2), tokensOf(bob2)]);

    const text = await readRoom(later, port, room);
    expectTokens(text, aliceEnd.typed, 'alice before the upgrade');
    expectTokens(text, bobEnd.typed, 'bob before the upgrade');
    expectTokens(text, alice2End.typed, 'alice after the upgrade');
    expectTokens(text, bob2End.typed, 'bob after the upgrade');
    expect(second.events('room-upgraded').length === 1, 'the room did not upgrade once');
    expect(second.events('room-upgrade-refused').length === 0, 'an upgrade was refused');
    expect(existsSync(path.join(rooms, `${room}.previous`)), 'the earlier state was not kept');

    // An earlier server that comes back cannot serve or replace the upgraded room.
    const stalePort = await freePort();
    const stale = await startServer(earlier, stalePort, rooms, 'earlier-stale');
    const late = startClient(earlier, stalePort, room, 'late', 'join', ['--timeout', '2500']);
    const failed = await late.line((line) => line.joinFailed, 'the stale server to refuse');
    expect(
      failed.joinFailed === 'collaboration-server-outdated' && failed.action === 'wait',
      `stale server: ${JSON.stringify(failed)}`
    );
    await stop(stale);
    expectTokens(await readRoom(later, port, room), alice2End.typed, 'after the stale server');
    await stop(second);
    return {
      before: aliceEnd.typed.length + bobEnd.typed.length,
      refusedOnHold: aliceEnd.refused + bobEnd.refused,
      after: alice2End.typed.length + bob2End.typed.length,
    };
  },

  /**
   * Clients first. A page already runs the later app while the server is still the earlier
   * one. The page waits, and joins when the later server arrives.
   */
  async 'clients-first'({ earlier, later, work }) {
    const rooms = path.join(work, 'rooms-clients-first');
    mkdirSync(rooms);
    const port = await freePort();
    const room = roomName('clients-first');
    const first = await startServer(earlier, port, rooms, 'earlier-1');
    const alice = startClient(earlier, port, room, 'alice', 'create', ['--prefix', 'a']);
    await alice.line((line) => line.typedCount >= 20, 'alice to type');
    alice.kill();
    const aliceEnd = await tokensOf(alice);

    const early = startClient(later, port, room, 'early', 'join', ['--prefix', 'e']);
    await sleep(1500);
    expect(!early.lines.some((line) => line.joined || line.joinFailed), 'the later page did not wait');
    await stop(first);
    const second = await startServer(later, port, rooms, 'later-1');
    await early.line((line) => line.joined, 'the waiting page to join by itself');
    await early.line((line) => line.typedCount >= 10, 'the waiting page to type');
    early.kill();
    const earlyEnd = await tokensOf(early);
    const text = await readRoom(later, port, room);
    expectTokens(text, aliceEnd.typed, 'alice');
    expectTokens(text, earlyEnd.typed, 'the waiting page');
    await stop(second);
    return { before: aliceEnd.typed.length, after: earlyEnd.typed.length };
  },

  /**
   * A rolling deployment. A later server starts while the earlier server still holds the
   * room with a participant who types. The later server waits for it, then upgrades.
   */
  async overlap({ earlier, later, work }) {
    const rooms = path.join(work, 'rooms-overlap');
    mkdirSync(rooms);
    const [earlierPort, laterPort] = [await freePort(), await freePort()];
    const room = roomName('overlap');
    const first = await startServer(earlier, earlierPort, rooms, 'earlier-1');
    const alice = startClient(earlier, earlierPort, room, 'alice', 'create', ['--prefix', 'a']);
    await alice.line((line) => line.typedCount >= 20, 'alice to type');
    // The room exists in storage, as a room does that a deployment meets.
    await stored(rooms, room);

    const second = await startServer(later, laterPort, rooms, 'later-1');
    const carol = startClient(later, laterPort, room, 'carol', 'join', ['--prefix', 'c']);
    await second.line(
      (line) => line.event?.type === 'room-upgrade-deferred',
      'the later server to wait for the holder'
    );
    // Alice still types on the earlier server, and none of it may be lost.
    const typedSoFar = alice.lines.filter((line) => line.typedCount).at(-1).typedCount;
    await alice.line((line) => line.typedCount >= typedSoFar + 20, 'alice to keep typing');
    expect(second.events('room-upgraded').length === 0, 'the room upgraded under its holder');

    const drained = await stop(first);
    expect(drained?.answered === 1, `drain: ${JSON.stringify(drained)}`);
    await carol.line((line) => line.joined, 'carol to join after the holder stopped');
    await carol.line((line) => line.typedCount >= 10, 'carol to type');
    alice.kill();
    carol.kill();
    const [aliceEnd, carolEnd] = await Promise.all([tokensOf(alice), tokensOf(carol)]);
    const text = await readRoom(later, laterPort, room);
    expectTokens(text, aliceEnd.typed, 'alice on the earlier server');
    expectTokens(text, carolEnd.typed, 'carol on the later server');
    await stop(second);
    return { before: aliceEnd.typed.length, after: carolEnd.typed.length };
  },

  /**
   * Rooms that nobody opens. A room stored without an export cannot upgrade. The earlier
   * server gives each room an export when it starts, so the later server upgrades them all.
   */
  async 'cold-rooms'({ earlier, later, work }) {
    const rooms = path.join(work, 'rooms-cold');
    mkdirSync(rooms);
    const port = await freePort();
    const names = [0, 1, 2].map((index) => roomName(`cold-${index}`));
    const first = await startServer(earlier, port, rooms, 'earlier-1');
    const typed = [];
    for (const [index, room] of names.entries()) {
      const author = startClient(earlier, port, room, `author-${index}`, 'create', [
        '--prefix',
        `r${index}t`,
      ]);
      await author.line((line) => line.typedCount >= 10, 'the author to type');
      author.kill();
      typed.push((await tokensOf(author)).typed);
    }
    await stop(first);
    // As rooms stored before the server kept exports: the state alone.
    for (const room of names) {
      rmSync(path.join(rooms, `${room}.docx`));
      rmSync(path.join(rooms, `${room}.digest`));
    }

    // Without the backfill, a later server must refuse these rooms.
    const copy = path.join(work, 'rooms-cold-no-backfill');
    cpSync(rooms, copy, { recursive: true });
    const refusing = await startServer(later, port, copy, 'later-no-backfill');
    const refusedReader = startClient(later, port, names[0], 'reader', 'read', ['--timeout', '4000']);
    await refusedReader.exited;
    expect(
      refusing.events('room-upgrade-refused').some((event) => event.reason === 'no-export'),
      'a room without an export was not refused'
    );
    await stop(refusing);

    const backfilling = await startServer(earlier, port, rooms, 'earlier-2');
    await backfilling.line(
      () => backfilling.events('room-export-backfilled').length === names.length,
      'every room to get an export'
    );
    await stop(backfilling);
    const second = await startServer(later, port, rooms, 'later-1');
    for (const [index, room] of names.entries()) {
      expectTokens(await readRoom(later, port, room), typed[index], `room ${index}`);
    }
    expect(second.events('room-upgraded').length === names.length, 'not every room upgraded');
    expect(second.events('room-upgrade-refused').length === 0, 'an upgrade was refused');
    await stop(second);
    return { rooms: names.length, before: typed.flat().length };
  },

  /**
   * A crash. The earlier server dies without a drain, and its hold stays in storage. The
   * later server waits until the hold ends, then upgrades the last stored room.
   */
  async crash({ earlier, later, work }) {
    const rooms = path.join(work, 'rooms-crash');
    mkdirSync(rooms);
    const port = await freePort();
    const room = roomName('crash');
    const first = await startServer(earlier, port, rooms, 'earlier-1', 3000);
    const alice = startClient(earlier, port, room, 'alice', 'create', ['--prefix', 'a']);
    await alice.line((line) => line.typedCount >= 40, 'alice to type');
    first.kill('SIGKILL');
    await first.exited;
    const second = await startServer(later, port, rooms, 'later-1', 3000);
    const aliceEnd = await tokensOf(alice);
    expect((await alice.exited) === 42, 'alice did not reload');
    const alice2 = startClient(later, port, room, 'alice', 'join', ['--prefix', 'c']);
    await alice2.line((line) => line.joined, 'alice to join after the hold ended');
    expect(second.events('room-upgrade-deferred').length > 0, 'the later server did not wait');
    alice2.kill();
    await tokensOf(alice2);
    const text = await readRoom(later, port, room);
    const lost = aliceEnd.typed.filter((token) => !text.includes(token));
    // Only what the dead server had not stored can be missing: the tail, never the middle.
    const firstLost = lost.length ? aliceEnd.typed.indexOf(lost[0]) : aliceEnd.typed.length;
    expect(
      lost.length === aliceEnd.typed.length - firstLost,
      'tokens are missing from the middle of what the server stored'
    );
    expect(firstLost > 0, 'the stored room holds none of the tokens');
    await stop(second);
    return { before: aliceEnd.typed.length, lostWithTheCrash: lost.length };
  },
};

/**
 * Scenarios for two builds of one format, run with `--only`. A release that adds the room
 * upgrade protocol must work beside the releases of its format that lack it.
 */
const sameFormat = {
  /**
   * One room, one participant of each build. The server changes from the build without the
   * protocol to the build with it, and back. Nobody reloads, and no token is lost.
   */
  async 'same-format'({ earlier, later, work }) {
    const rooms = path.join(work, 'rooms-same-format');
    mkdirSync(rooms);
    const port = await freePort();
    const room = roomName('same-format');
    const typedBy = (client) => client.lines.filter((line) => line.typedCount).at(-1)?.typedCount ?? 0;
    const more = async (client, count, what) => {
      const from = typedBy(client);
      await client.line((line) => line.typedCount >= from + count, what);
    };
    let server = await startServer(earlier, port, rooms, 'without-protocol-1');
    const plain = startClient(earlier, port, room, 'plain', 'create', ['--prefix', 'p']);
    await plain.line((line) => line.joined, 'the participant without the protocol to create');
    const capable = startClient(later, port, room, 'capable', 'join', ['--prefix', 'q']);
    await capable.line((line) => line.joined, 'the participant with the protocol to join');
    await more(plain, 20, 'typing on the first server');
    await more(capable, 20, 'typing on the first server');
    // A participant types offline too, so wait until each one is with the next server.
    const swap = async (directory, id) => {
      const marks = [plain, capable].map((client) => client.lines.length);
      await stop(server);
      const next = await startServer(directory, port, rooms, id);
      await Promise.all(
        [plain, capable].map((client, at) =>
          client.line(
            (line) => client.lines.indexOf(line) >= marks[at] && line.status === 'ready',
            `${client.label} to reach ${id}`
          )
        )
      );
      return next;
    };
    server = await swap(later, 'with-protocol');
    await more(plain, 20, 'typing after the server gained the protocol');
    await more(capable, 20, 'typing after the server gained the protocol');
    const withProtocol = server;
    server = await swap(earlier, 'without-protocol-2');
    // Only the participant that holds the protocol is asked, and it answers.
    const drained = withProtocol.events('rooms-drained').at(-1);
    expect(drained?.asked === 1 && drained.answered === 1, `drain: ${JSON.stringify(drained)}`);
    await more(plain, 20, 'typing after the rollback');
    await more(capable, 20, 'typing after the rollback');
    plain.kill();
    capable.kill();
    const [plainEnd, capableEnd] = await Promise.all([tokensOf(plain), tokensOf(capable)]);
    expect((await plain.exited) === 0 && (await capable.exited) === 0, 'a participant reloaded');
    const text = await readRoom(earlier, port, room);
    expectTokens(text, plainEnd.typed, 'the participant without the protocol');
    expectTokens(text, capableEnd.typed, 'the participant with the protocol');
    await stop(server);
    return { plain: plainEnd.typed.length, capable: capableEnd.typed.length };
  },
};

const earlierTarballs = option('--earlier');
const laterTarballs = option('--later');
if (!earlierTarballs || !laterTarballs) {
  console.error('Usage: check.mjs --earlier <dir> --later <dir> [--only <scenario>] [--keep]');
  process.exit(2);
}
const work = mkdtempSync(path.join(tmpdir(), 'collaboration-hands-off-'));
let failed = 0;
try {
  console.log(`Hands-off upgrade check in ${work}`);
  const context = {
    work,
    earlier: install(work, 'earlier', path.resolve(earlierTarballs)),
    later: install(work, 'later', path.resolve(laterTarballs)),
  };
  const only = option('--only');
  const selected = only && sameFormat[only] ? sameFormat : scenarios;
  for (const [name, scenario] of Object.entries(selected)) {
    if (only && only !== name) continue;
    try {
      const result = await scenario(context);
      console.log(`pass  ${name}  ${JSON.stringify(result)}`);
    } catch (error) {
      failed += 1;
      console.log(`FAIL  ${name}  ${error.message}`);
    } finally {
      for (const child of [...running]) child.kill('SIGKILL');
      await Promise.all([...running].map((child) => child.exited));
    }
  }
  console.log(failed === 0 ? '\nHands-off upgrade check passed' : `\n${failed} scenarios failed`);
} finally {
  if (process.argv.includes('--keep')) console.log(`Kept ${work}`);
  else rmSync(work, { recursive: true, force: true });
}
process.exit(failed === 0 ? 0 : 1);
