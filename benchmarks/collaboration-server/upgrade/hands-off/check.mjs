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
// --only     run one scenario: drain, clients-first, overlap, cold-rooms, crash, missing-peer, or
//            same-format, for two builds of one format
// --previous optional build on the earlier format, creates the drain room before the bridge
// --next     optional third package directory, adds the successive-upgrades scenario
// --installed  use isolated installations from the compatibility matrix instead of tarballs
// --keep     keep the working directory and print where it is
//
// Each participant types tokens such as `a17;` and records each one that its session
// admitted. A scenario passes when the upgraded room holds every admitted token.

import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:net';
import {
  existsSync,
  cpSync,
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
  if (process.argv.includes('--installed')) {
    // Keep the matrix's verified SDK and Yjs installations intact. Add only missing transport packages.
    for (const file of ['package.json', 'package-lock.json'])
      cpSync(path.join(here, 'transport', file), path.join(directory, file));
    const result = spawnSync(
      'npm',
      ['ci', '--legacy-peer-deps', '--ignore-scripts', '--no-audit', '--no-fund'],
      { cwd: directory, stdio: ['ignore', 'ignore', 'inherit'] }
    );
    if (result.status !== 0) throw new Error('Cannot install the room test transport');
    const modules = path.join(directory, 'node_modules');
    for (const name of readdirSync(modules))
      if (existsSync(path.join(tarballs, 'node_modules', name)))
        rmSync(path.join(modules, name), { recursive: true, force: true });
    cpSync(path.join(tarballs, 'node_modules'), modules, {
      recursive: true,
      verbatimSymlinks: true,
    });
  } else {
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
  }
  for (const script of ['server.mjs', 'client.mjs', 'client-sync.mjs']) {
    cpSync(path.join(here, script), path.join(directory, script));
  }
  for (const script of ['sqlite-rooms.ts', 'recover-rooms.ts'])
    cpSync(
      path.join(root, 'examples/collaboration-hocuspocus/server', script),
      path.join(directory, script)
    );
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
  // The final confirmation or refusal can still be in the pipe at exit.
  const exited = new Promise((resolve) => child.once('close', (code) => resolve(code)));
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
            reject(
              new Error(
                `${label}: exited with ${exitCode} before ${what}\n${lines
                  .slice(-8)
                  .map((line) => JSON.stringify(line))
                  .join('\n')}\n${errors.slice(-4000)}`
              )
            );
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

async function startServer(directory, port, rooms, id, holdMs, previous, recoveryMs = 90000) {
  const server = start(
    directory,
    'server.mjs',
    [
      '--port',
      String(port),
      '--rooms',
      rooms,
      '--id',
      id,
      ...(holdMs ? ['--hold-ms', String(holdMs)] : []),
      '--recovery-ms',
      String(recoveryMs),
      ...(previous ? ['--previous-server', path.join(previous, 'server.mjs')] : []),
    ],
    `server ${id}`
  );
  // The replacement listens only after the previous build finishes its recovery window.
  await server.line(
    (line) => line.listening === port,
    'the server to listen',
    30_000 + (previous ? recoveryMs : 0)
  );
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

function inDatabase(rooms, run) {
  const db = new DatabaseSync(path.join(rooms, 'rooms.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout=5000');
    return run(db);
  } finally {
    db.close();
  }
}

/** A cold room also needs the last writer to disconnect and the server to release its hold. */
async function stored(rooms, room, { cold = false } = {}) {
  const deadline = Date.now() + 15_000;
  const query = cold
    ? `SELECT digest FROM rooms WHERE name=? AND owner IS NULL AND hash=digest
       AND NOT EXISTS (SELECT 1 FROM replicas WHERE room=rooms.name)`
    : 'SELECT digest FROM rooms WHERE name=?';
  while (!inDatabase(rooms, (db) => db.prepare(query).get(room)?.digest)) {
    if (Date.now() > deadline)
      throw new Error(`${room} was not stored${cold ? ' and released' : ''}`);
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
    // Keep one database and one room ID across the original deployment, bridge and format change.
    const previous = option('--previous');
    let original = [];
    if (previous) {
      const build = install(work, 'previous', path.resolve(previous));
      const server = await startServer(build, port, rooms, 'original');
      const author = startClient(build, port, room, 'alice', 'create', ['--prefix', 'p']);
      await author.line((line) => line.typedCount >= 20, 'edits before the bridge');
      author.kill();
      original = (await tokensOf(author)).typed;
      expect(original.length >= 20, 'missing original edits');
      await stop(server);
    }
    const first = await startServer(earlier, port, rooms, 'earlier-1');
    const alice = startClient(earlier, port, room, 'alice', previous ? 'join' : 'create', [
      '--prefix',
      'a',
    ]);
    await alice.line((line) => line.joined, 'alice to open the room');
    const bob = startClient(earlier, port, room, 'bob', 'join', ['--prefix', 'b']);
    await bob.line((line) => line.joined, 'bob to join');
    await alice.line((line) => line.typedCount >= 30, 'alice to type');
    await bob.line((line) => line.typedCount >= 30, 'bob to type');

    expect(first.events('room-upgraded').length === 0, 'the bridge converted a room');
    if (previous) expectTokens(await readRoom(earlier, port, room), original, 'bridge');

    // The deployment: no pause, no export job, no message to the participants.
    const drained = await stop(first);
    expect(drained?.asked === 2 && drained.answered === 2, `drain: ${JSON.stringify(drained)}`);
    const second = await startServer(later, port, rooms, 'later-1');
    const [aliceEnd, bobEnd] = await Promise.all([tokensOf(alice), tokensOf(bob)]);
    expect((await alice.exited) === 42 && (await bob.exited) === 42, 'participants did not reload');
    for (const end of [aliceEnd, bobEnd])
      expect(end.reload === 'collaboration-client-outdated', 'missing refresh direction');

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
    expect(
      inDatabase(
        rooms,
        (db) => db.prepare('SELECT previous FROM rooms WHERE name=?').get(room)?.previous
      ),
      'the earlier state was not kept'
    );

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
    const reopened = await startServer(later, port, rooms, 'reopened');
    const saved = await readRoom(later, port, room);
    const edits = [original, aliceEnd.typed, bobEnd.typed, alice2End.typed, bob2End.typed].flat();
    expectTokens(saved, edits, 'after restart');
    expect(
      edits.every((token) => saved.indexOf(token) === saved.lastIndexOf(token)),
      'duplicate edit after restart'
    );
    expect(reopened.events('room-upgraded').length === 0, 'repeat migration after restart');
    await stop(reopened);
    return {
      original: original.length,
      asked: drained.asked,
      answered: drained.answered,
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
    expect(
      !early.lines.some((line) => line.joined || line.joinFailed),
      'the later page did not wait'
    );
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
        '--confirm-edits',
      ]);
      await author.line((line) => line.typedCount >= 10, 'the author to type');
      author.kill();
      const end = await tokensOf(author);
      expect(end.confirmed && (await author.exited) === 0, `${room}: unconfirmed edits`);
      typed.push(end.typed);
      await stored(rooms, room, { cold: true });
    }
    await stop(first);
    // As rooms stored before the server kept exports: the state alone.
    inDatabase(rooms, (db) => db.exec('UPDATE rooms SET docx=NULL,digest=NULL'));
    // Without the backfill, a later server must refuse these rooms.
    const copy = path.join(work, 'rooms-cold-no-backfill');
    cpSync(rooms, copy, { recursive: true });
    const refusing = await startServer(later, port, copy, 'later-no-backfill');
    const refusedReader = startClient(later, port, names[0], 'reader', 'read', [
      '--timeout',
      '20000',
    ]);
    // The reader and server use separate pipes. The reader can exit before
    // this process sees the server's refusal, even when both were correct.
    const failure = await refusedReader.line((line) => line.joinFailed, 'a refused join');
    expect(
      failure.joinFailed === 'saved-room-unavailable' && (await refusedReader.exited) === 1,
      `unexpected reader failure: ${failure.joinFailed}`
    );
    await refusing.line(
      ({ event }) =>
        event?.type === 'room-upgrade-refused' &&
        event.roomName === names[0] &&
        event.reason === 'no-export',
      `the server to refuse ${names[0]} without an export`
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

  // A lost browser cannot prevent another room from completing its upgrade.
  async 'missing-peer'({ earlier, later, work }) {
    const rooms = path.join(work, 'rooms-missing');
    mkdirSync(rooms);
    const port = await freePort();
    // Shorten only the killed server's lease. The replacement needs the normal lease during migration.
    const first = await startServer(earlier, port, rooms, 'bridge', 3000);
    const live = roomName('returning');
    const blocked = roomName('missing');
    const alice = startClient(earlier, port, live, 'alice', 'create', ['--prefix', 'a']);
    const bob = startClient(earlier, port, blocked, 'bob', 'create', ['--prefix', 'b']);
    for (const peer of [alice, bob])
      await peer.line((line) => line.typedCount >= 20, 'both rooms open');
    first.kill('SIGKILL');
    await first.exited;
    bob.kill('SIGKILL');
    await bob.exited;
    const prior = inDatabase(
      rooms,
      (db) => db.prepare('SELECT hash FROM rooms WHERE name=?').get(blocked)?.hash
    );
    const second = await startServer(later, port, rooms, 'replacement', undefined, earlier, 12000);
    expect(
      second.lines.some((line) => line.blocked === 1),
      'wrong number of blocked rooms'
    );
    const edits = (await tokensOf(alice)).typed;
    expectTokens(await readRoom(later, port, live), edits, 'unaffected room');
    const reader = startClient(later, port, blocked, 'reader', 'read', ['--timeout', '3000']);
    expect((await reader.exited) !== 0, 'missing peer did not prevent an upgrade');
    expect(
      inDatabase(
        rooms,
        (db) => db.prepare('SELECT hash FROM rooms WHERE name=?').get(blocked)?.hash
      ) === prior,
      'blocked state changed'
    );
    expect(second.events('room-upgraded').length === 1, 'unexpected room upgrade');
    await stop(second);
    return { recovered: edits.length, blocked: 1 };
  },

  // Both clients keep editing while the previous server is down.
  async crash({ earlier, later, work }) {
    const rooms = path.join(work, 'rooms-crash');
    mkdirSync(rooms);
    const port = await freePort();
    const room = roomName('crash');
    const first = await startServer(earlier, port, rooms, 'earlier-1', 3000);
    const alice = startClient(earlier, port, room, 'alice', 'create', ['--prefix', 'a']);
    await alice.line((line) => line.typedCount >= 40, 'alice to type');
    const bob = startClient(earlier, port, room, 'bob', 'join', ['--prefix', 'b']);
    await bob.line((line) => line.typedCount >= 20, 'bob to type');
    first.kill('SIGKILL');
    await first.exited;
    const peers = [alice, bob];
    await Promise.all(
      peers.map((peer) => {
        const count = peer.lines.filter((line) => line.typedCount).at(-1).typedCount;
        return peer.line((line) => line.typedCount >= count + 20, 'offline edits');
      })
    );
    const second = await startServer(later, port, rooms, 'later', undefined, earlier);
    const tokens = (await Promise.all(peers.map(tokensOf))).flatMap((end) => end.typed);
    for (const peer of peers) expect((await peer.exited) === 42, 'missing reload');
    expect(
      second.events('rooms-drained').some((e) => e.asked === 2 && e.answered === 2),
      'incomplete drain'
    );
    let lost = 0;
    for (const server of [second, null]) {
      const live = server ?? (await startServer(later, port, rooms, 'reopen'));
      const text = await readRoom(later, port, room);
      lost += tokens.filter((token) => !text.includes(token)).length;
      expectTokens(text, tokens, 'crash');
      expect(
        tokens.every((token) => text.indexOf(token) === text.lastIndexOf(token)),
        'duplicate token'
      );
      await stop(live);
    }
    return { before: tokens.length, lostWithTheCrash: lost };
  },
};

/**
 * Scenarios for two builds of one format, run with `--only`. A release that adds the room
 * upgrade protocol must work beside the releases of its format that lack it.
 */
const sameFormat = {
  /**
   * One participant runs each build. The server upgrades and rolls back. Nobody reloads, and no token is lost.
   */
  async 'same-format'({ earlier, later, work }) {
    const rooms = path.join(work, 'rooms-same-format');
    mkdirSync(rooms);
    const port = await freePort();
    const room = roomName('same-format');
    const typedBy = (client) =>
      client.lines.filter((line) => line.typedCount).at(-1)?.typedCount ?? 0;
    const more = async (client, count, what) => {
      const from = typedBy(client);
      await client.line((line) => line.typedCount >= from + count, what);
    };
    let server = await startServer(earlier, port, rooms, 'earlier-1');
    const expectedReplies =
      server.lines.find((line) => line.listening).drains === 'function' ? 2 : 1;
    const plain = startClient(earlier, port, room, 'plain', 'create', [
      '--prefix',
      'p',
      '--confirm-edits',
    ]);
    await plain.line((line) => line.joined, 'the earlier participant to create');
    const capable = startClient(later, port, room, 'capable', 'join', [
      '--prefix',
      'q',
      '--confirm-edits',
    ]);
    await capable.line((line) => line.joined, 'the later participant to join');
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
    server = await swap(later, 'later');
    await more(plain, 20, 'typing after the server upgrade');
    await more(capable, 20, 'typing after the server upgrade');
    const withProtocol = server;
    server = await swap(earlier, 'earlier-2');
    // Every participant that supports the protocol must answer.
    const drained = withProtocol.events('rooms-drained').at(-1);
    expect(
      drained?.asked === expectedReplies && drained.answered === expectedReplies,
      `drain: ${JSON.stringify(drained)}`
    );
    await more(plain, 20, 'typing after the rollback');
    await more(capable, 20, 'typing after the rollback');
    plain.kill();
    capable.kill();
    const [plainEnd, capableEnd] = await Promise.all([tokensOf(plain), tokensOf(capable)]);
    for (const [client, end] of [
      [plain, plainEnd],
      [capable, capableEnd],
    ]) {
      expect(!end.reload, client.label + ' reloaded');
      expect(
        end.confirmed === true,
        client.label + ' did not receive confirmation for the final edits'
      );
      expect((await client.exited) === 0, client.label + ' failed to exit cleanly');
    }
    const text = await readRoom(earlier, port, room);
    expectTokens(text, plainEnd.typed, 'the earlier participant');
    expectTokens(text, capableEnd.typed, 'the later participant');
    await stop(server);
    return { plain: plainEnd.typed.length, capable: capableEnd.typed.length };
  },
};

// Exercise two consecutive format changes on the same storage and room IDs.
// Pass a third packed build with --next. Never override a version in the running SDK.
const nextTarballs = option('--next');
if (nextTarballs)
  scenarios['successive-upgrades'] = async ({ earlier, later, work }) => {
    const next = install(work, 'next', path.resolve(nextTarballs));
    const rooms = path.join(work, 'successive');
    mkdirSync(rooms);
    const port = await freePort();
    const names = ['legal', 'finance', 'support'].map(roomName);
    const history = names.map(() => []);
    let prior;
    for (const [index, build] of [earlier, later, next].entries()) {
      const server = await startServer(build, port, rooms, 'deployment-' + index);
      const clients = names.map((name, i) =>
        startClient(build, port, name, 'author', index ? 'join' : 'create', [
          '--prefix',
          String.fromCharCode(97 + index * 3 + i),
        ])
      );
      await Promise.all(
        clients.map((client) => client.line((line) => line.typedCount >= 20, 'all authors to type'))
      );
      if (index) {
        const events = server.events('room-upgraded');
        expect(
          events.length === names.length && events.every((e) => e.from === prior && e.to !== prior),
          'expected one forward migration per room'
        );
      }
      prior = server.lines.find((line) => line.listening).format;
      for (const client of clients) client.kill();
      for (const [i, client] of clients.entries())
        history[i].push(...(await tokensOf(client)).typed);
      await stop(server);
    }
    const reopened = await startServer(next, port, rooms, 'reopened');
    for (const [i, name] of names.entries()) {
      const text = await readRoom(next, port, name);
      expectTokens(text, history[i], name);
      expect(
        history[i].every((token) => text.indexOf(token) === text.lastIndexOf(token)),
        'duplicate edit'
      );
      for (const [j, other] of history.entries())
        if (i !== j)
          expect(!other.some((token) => text.includes(token)), 'edits leaked across rooms');
    }
    expect(reopened.events('room-upgraded').length === 0, 'repeat migration after restart');
    await stop(reopened);
    return {
      rooms: names.length,
      upgrades: names.length * 2,
      edits: history.flat().length,
      format: prior,
    };
  };

const earlierTarballs = option('--earlier');
const laterTarballs = option('--later');
if (!earlierTarballs || !laterTarballs) {
  console.error('Usage: check.mjs --earlier <dir> --later <dir> [--only <scenario>] [--keep]');
  process.exit(2);
}
const work = mkdtempSync(path.join(tmpdir(), 'collaboration-hands-off-'));
const evidence = {};
let failed = 0;
try {
  console.log(`Hands-off upgrade check in ${work}`);
  const context = {
    work,
    earlier: install(work, 'earlier', path.resolve(earlierTarballs)),
    later: install(work, 'later', path.resolve(laterTarballs)),
  };
  const only = option('--only');
  const selected = only && Object.hasOwn(sameFormat, only) ? sameFormat : scenarios;
  if (only && !Object.hasOwn(selected, only)) throw new Error('Unknown scenario: ' + only);
  for (const [name, scenario] of Object.entries(selected)) {
    if (only && only !== name) continue;
    try {
      const result = await scenario(context);
      evidence[name] = result;
      console.log(`pass  ${name}  ${JSON.stringify(result)}`);
    } catch (error) {
      failed += 1;
      console.log(`FAIL  ${name}  ${error.message}`);
    } finally {
      for (const child of [...running]) child.kill('SIGKILL');
      await Promise.all([...running].map((child) => child.exited));
    }
  }
  if (!failed && process.argv.includes('--installed'))
    console.log('ROOM_RESULTS ' + JSON.stringify(evidence));
  console.log(failed === 0 ? '\nHands-off upgrade check passed' : `\n${failed} scenarios failed`);
} finally {
  if (process.argv.includes('--keep')) console.log(`Kept ${work}`);
  else rmSync(work, { recursive: true, force: true });
}
process.exit(failed === 0 ? 0 : 1);
