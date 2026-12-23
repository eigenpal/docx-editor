/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// What both editors hold when a remote install returns, after a listener split paragraphs in it.
// Every check that names the return reads before anything is awaited, so an edit, a journal, or a
// view that arrives one microtask later fails. `document-held-edit-work.test.ts` limits the cost of
// the same case; these checks keep a stale result from meeting those limits.
//
// A split divides the runs of one paragraph (`w:p`, `CT_P`, ECMA-376 Part 1, 17.3.1.22) between
// two. The first keeps its `w14:paraId`, an extension attribute, and the second gets a new one.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import * as Y from 'yjs';
import { readCollaborationDocument } from '../document-read.ts';
import {
  HELD_ROUTES,
  closeHeldPairs,
  coldPackage,
  internalsOf,
  linesDocument,
  openHeldPair,
  paragraphsIn,
  readView,
  settle,
  splitTexts,
  type EditResult,
  type HeldPair,
} from './document-held-edit-support.ts';
import { createPeerHarness } from './document-peer-support.ts';
import { loadPackage, packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('held-edit-freshness', { offlineEditing: true });
afterEach(() => closeHeldPairs(harness));

const SIZE = 3;
const BURST = 5;
const WANT = splitTexts(SIZE, BURST);

/**
 * Alice's edit arrives, and Bob's listener splits off five characters. `atReturn` is what both
 * hold when the install returns: reads that change nothing, so none can bring another up to date.
 * This must not be `async`: awaiting its result would first run the microtasks the install queued.
 */
function splitDuringInstall(pair: HeldPair) {
  const { alice, bob, author, applied, install } = pair;
  const before = paragraphsIn(author.package());
  const results: EditResult[] = [];
  let sentInListener = -1;
  install(() => {
    for (let index = 0; index < BURST; index += 1) results.push(author.split(index, 1));
    sentInListener = applied.length;
  });
  const atReturn = {
    mine: author.package(),
    theirs: alice.store.currentPackage(),
    applied: applied.length,
    shared: [bob, alice].map(({ ydoc }) =>
      [...Y.decodeStateVector(Y.encodeStateVector(ydoc))].sort()
    ),
    status: bob.room.session.statusSnapshot(),
  };
  return { ...pair, before, results, sentInListener, atReturn };
}

/** The paragraphs of saved XML, read without this package's own reader. */
function savedParagraphs(bytes: Uint8Array): { text: string; paraId: string }[] {
  const xml = strFromU8(unzipSync(bytes)['word/document.xml']!);
  return [...xml.matchAll(/<w:p(?=[\s>])([^>]*)>(.*?)<\/w:p>/gs)].map(
    ([, attributes, content]) => ({
      paraId: /w14:paraId="([^"]*)"/.exec(attributes!)?.[1] ?? '',
      text: [...content!.matchAll(/<w:t(?=[\s>])[^>]*>([^<]*)<\/w:t>/g)]
        .map(([, text]) => text)
        .join(''),
    })
  );
}

for (const route of HELD_ROUTES)
  describe(`when an install with held splits returns, through the ${route}`, () => {
    test('each edit succeeded, and its journal is in the shared state of both', async () => {
      const { results, applied, sentInListener, atReturn } = splitDuringInstall(
        await openHeldPair(harness, route, linesDocument(SIZE))
      );
      expect(results).toEqual(Array(BURST).fill({ ok: true, changed: true }));
      // The edits were held: the session took none while the listener ran.
      expect(sentInListener).toBe(0);
      expect(atReturn.applied).toBe(BURST);
      expect(atReturn.shared[1]).toEqual(atReturn.shared[0]!);
      expect(atReturn.status).toMatchObject({ status: 'ready', failureCount: 0 });
      // Each split divides the paragraph the last one made. So the paragraphs the journals made,
      // in the order they were sent, are the new paragraphs from top to bottom.
      const made = applied.map(({ effects }) =>
        effects.flatMap((effect) =>
          effect.kind === 'putNode' && effect.descriptor.kind === 'paragraph'
            ? [effect.descriptor.logicalId]
            : []
        )
      );
      const added = paragraphsIn(atReturn.mine).slice(1, BURST + 1);
      expect(made).toEqual(added.map(({ nodeId }) => [nodeId]));
      await settle();
      expect(applied).toHaveLength(BURST);
    });

    test('both editors show the exact text under the same paragraph ids', async () => {
      const { bob, before, atReturn } = splitDuringInstall(
        await openHeldPair(harness, route, linesDocument(SIZE))
      );
      const mine = paragraphsIn(atReturn.mine);
      const theirs = paragraphsIn(atReturn.theirs);
      expect(mine.map(({ text }) => text)).toEqual(WANT);
      expect(theirs.map(({ text }) => text)).toEqual(WANT);
      expect(theirs.map(({ paraId }) => paraId)).toEqual(mine.map(({ paraId }) => paraId));
      // The split paragraph and the untouched ones keep their ids; every new one is unique.
      const kept = [mine[0]!, ...mine.slice(BURST + 1)];
      expect(kept.map(({ paraId, nodeId }) => [paraId, nodeId])).toEqual(
        before.map(({ paraId, nodeId }) => [paraId, nodeId])
      );
      expect(new Set(mine.map(({ paraId }) => paraId)).size).toBe(WANT.length);
      expect(mine.every(({ paraId }) => /^[0-9A-F]{8}$/.test(paraId))).toBe(true);
      // Bob's node ids stay local until the next install. Each one names Alice's node.
      expect(
        mine.map(({ nodeId }) => internalsOf(bob).identityMap.resolve(nodeId) as string)
      ).toEqual(theirs.map(({ nodeId }) => nodeId));
    });

    test('the current view of each session is the document that a new replica builds', async () => {
      const { alice, bob, atReturn } = splitDuringInstall(
        await openHeldPair(harness, route, linesDocument(SIZE))
      );
      const cold = coldPackage(bob.ydoc);
      expect(paragraphsIn(cold).map(({ text }) => text)).toEqual(WANT);
      const shown = [atReturn.mine, atReturn.theirs, readView(bob), readView(alice)];
      for (const pkg of shown) expect(packageFingerprint(pkg)).toBe(packageFingerprint(cold));
      for (const peer of [bob, alice])
        expect(paragraphsIn(readView(peer))).toEqual(paragraphsIn(cold));
    });

    test('each save holds the edits, as XML and after a reopen', async () => {
      const { alice, bob, author, atReturn } = splitDuringInstall(
        await openHeldPair(harness, route, linesDocument(SIZE))
      );
      const ids = paragraphsIn(atReturn.mine).map(({ paraId }) => paraId);
      const want = WANT.map((text, index) => ({ text, paraId: ids[index]! }));
      // Every save starts before anything is awaited. Bob's is last: a save of an editor first
      // sends what the editor holds back.
      const saving = [
        Promise.resolve(alice.port.save()),
        Promise.resolve(readCollaborationDocument(alice.ydoc)),
        Promise.resolve(readCollaborationDocument(bob.ydoc)),
        author.save(),
      ];
      for (const bytes of await Promise.all(saving)) {
        expect(savedParagraphs(bytes)).toEqual(want);
        const reopened = paragraphsIn(loadPackage(bytes));
        expect(reopened.map(({ text, paraId }) => ({ text, paraId }))).toEqual(want);
      }
    });

    test('the next edit goes into the paragraph that the last held split made', async () => {
      const { alice, bob, author } = splitDuringInstall(
        await openHeldPair(harness, route, linesDocument(SIZE))
      );
      expect(author.type(BURST, 0, 'NEXT ')).toEqual({ ok: true, changed: true });
      const want = WANT.map((text, index) => (index === BURST ? `NEXT ${text}` : text));
      for (const pkg of [author.package(), alice.store.currentPackage(), coldPackage(bob.ydoc)])
        expect(paragraphsIn(pkg).map(({ text }) => text)).toEqual(want);
      expect(bob.room.session.statusSnapshot()).toMatchObject({ status: 'ready', failureCount: 0 });
    });
  });
