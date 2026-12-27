/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// What each editor does for paragraph splits that a listener makes during a remote install.
// A split adds one paragraph (`w:p`, `CT_P`, ECMA-376 Part 1, 17.3.1.22) to the body.
//
// Each session has its own limit for each count, because each kind of work can grow alone: a
// pass can read nothing, and a read can build nothing. The count runs until no timer or frame
// is left (`settle`) after the install, after the first read of each view, and after a second
// read, which must add nothing. A long document costs the same as a short one.
//
// Counts only. `document-held-edit-freshness.test.ts` checks that the cheap result is right.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterEach, describe, expect, test } from 'bun:test';
import {
  HELD_BURSTS,
  HELD_ROUTES,
  PARAGRAPH_COUNTS,
  closeHeldPairs,
  coldPackage,
  internalsOf,
  linesDocument,
  openHeldPair,
  paragraphsIn,
  readView,
  settle,
  splitTexts,
  type HeldRoute,
  type Ledger,
  type SessionWork,
} from './document-held-edit-support.ts';
import { createPeerHarness } from './document-peer-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('held-edit-work', { offlineEditing: true });
afterEach(() => closeHeldPairs(harness));

const NO_PASS = {
  passes: 0,
  fullPasses: 0,
  recordReads: 0,
  nodeBuilds: 0,
  placementClaims: 0,
  blobBytes: 0,
};
const NO_WORK = { ...NO_PASS, indexRebuilds: 0, recordsAtIndexRebuilds: 0 };

/**
 * What each session may do, by the number of splits: the measured counts. The author makes one
 * pass to install Alice's edit and one for all the splits. The receiver makes one for each split,
 * and reads more in each: an update from a held burst repeats the edits that wait behind it.
 * These are upper limits. Lower one when a change removes the work.
 */
const LIMITS = {
  1: {
    author: { passes: 2, recordReads: 4, nodeBuilds: 4 },
    receiver: { passes: 1, recordReads: 3, nodeBuilds: 3 },
  },
  5: {
    author: { passes: 2, recordReads: 8, nodeBuilds: 8 },
    receiver: { passes: 5, recordReads: 21, nodeBuilds: 11 },
  },
  20: {
    author: { passes: 2, recordReads: 23, nodeBuilds: 23 },
    receiver: { passes: 20, recordReads: 231, nodeBuilds: 41 },
  },
} as const;

/** Each count of either session above its limit, by name. A count without a limit allows 0. */
function excess(cost: Ledger, burst: (typeof HELD_BURSTS)[number]): string[] {
  return (['author', 'receiver'] as const).flatMap((who) => {
    const limits: SessionWork = { ...NO_WORK, ...LIMITS[burst][who] };
    return (Object.keys(limits) as (keyof SessionWork)[])
      .filter((count) => cost[who][count] > limits[count])
      .map((count) => `${who} ${count}: ${cost[who][count]}, limit ${limits[count]}`);
  });
}

async function measure(route: HeldRoute, size: number, burst: number) {
  const pair = await openHeldPair(harness, route, linesDocument(size));
  const { alice, bob, author, install, ledger } = pair;
  install(() => {
    for (let index = 0; index < burst; index += 1) author.split(index, 1);
  });
  await settle();
  const read = async () => {
    for (const peer of [bob, alice]) {
      peer.room.session.flushPendingJournals();
      readView(peer);
    }
    await settle();
    return ledger();
  };
  const total = await read();
  expect(await read(), 'a second read of the views works').toEqual(total);
  // Fewer reads must not mean fewer edits.
  for (const pkg of [author.package(), alice.store.currentPackage()])
    expect(paragraphsIn(pkg).map(({ text }) => text)).toEqual(splitTexts(size, burst));
  return total;
}

for (const route of HELD_ROUTES)
  for (const burst of HELD_BURSTS)
    describe(`${burst} held splits through the ${route}`, () => {
      const known = new Map<number, Ledger>();
      const costIn = async (size: number): Promise<Ledger> => {
        const cost = known.get(size) ?? (await measure(route, size, burst));
        known.set(size, cost);
        return cost;
      };
      const [short, long] = PARAGRAPH_COUNTS;
      for (const size of PARAGRAPH_COUNTS)
        test(`stay within the limits of each session, in ${size} paragraphs`, async () => {
          const cost = await costIn(size);
          expect(excess(cost, burst)).toEqual([]);
          expect(cost.unowned, 'passes that no session made').toEqual(NO_PASS);
        });
      test(`cost the same in ${short} and ${long} paragraphs`, async () => {
        const cost = await costIn(short);
        expect(await costIn(long)).toEqual(cost);
      });
    });

// A limit cannot tell no work from a counter that lost its source. So make the work, and compare
// each count with the size of the document. No pass can make a placement claim today.
test('each count sees the work of its own session once', async () => {
  const { alice, bob, ledger } = await openHeldPair(harness, 'port', linesDocument(2));
  const records = internalsOf(bob).registry.schema.nodes.size;
  const want = { author: NO_WORK, receiver: NO_WORK, unowned: NO_PASS };
  expect(ledger()).toEqual(want);
  const fullPass = { ...NO_WORK, passes: 1, fullPasses: 1, recordReads: records };
  for (const [who, peer] of [
    ['author', bob],
    ['receiver', alice],
  ] as const) {
    internalsOf(peer).materializer.rebuildFull();
    internalsOf(peer).registry.rebuildDerivedIndexes();
    want[who] = { ...fullPass, indexRebuilds: 1, recordsAtIndexRebuilds: records };
    expect(ledger(), who).toEqual(want);
  }
  // A replica of the test's own is neither session's work. With no cache, it also builds each
  // node and copies the bytes of each binary part.
  let bytes = 0;
  for (const part of coldPackage(bob.ydoc).partBytes.values()) bytes += part.length;
  expect(bytes).toBeGreaterThan(0);
  want.unowned = {
    ...NO_PASS,
    passes: 1,
    fullPasses: 1,
    recordReads: records,
    nodeBuilds: records,
    blobBytes: bytes,
  };
  expect(ledger(), 'a replica of its own').toEqual(want);
});

for (const route of HELD_ROUTES)
  test(`an error of the listener reaches the test as it was, through the ${route}`, async () => {
    const { install } = await openHeldPair(harness, route, linesDocument(2));
    for (const error of [new Error('planned'), undefined, null, false, 0, '']) {
      let caught: { readonly error: unknown } | null = null;
      try {
        install(() => {
          throw error;
        });
      } catch (value) {
        caught = { error: value };
      }
      expect(caught).toEqual({ error });
      expect(caught!.error).toBe(error);
    }
  });
