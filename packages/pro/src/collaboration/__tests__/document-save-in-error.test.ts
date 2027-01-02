/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A replica in `error` keeps its last good document: the editor refuses edits, and `save()`
// returns that document as a package that opens again (main document part, ECMA-376 Part 1,
// §11.3.10). A person can then preserve a copy before a rejoin.
import { afterEach, expect, test } from 'bun:test';
import * as Y from 'yjs';
import {
  type Peer,
  caret,
  closePeers,
  converged,
  para,
  peer,
  plainText,
  run,
  savedXml,
  stored,
  sync,
} from './document-field-peers.ts';
import { zipDocument } from './document-peer-support.ts';
import { recordsOf } from './room-records-support.ts';
import {
  NODE_INITIAL_SHELL_FIELD,
  NODE_SHELL_FIELD,
  PACKAGE_NODES_KEY,
  PACKAGE_PARTS_KEY,
  makePartEntry,
  unpackNodeShell,
} from '../document/schema.ts';
import { asLogicalId } from '../document/identity.ts';

afterEach(closePeers);

const GOOD = 'Alpha typedBeta';

async function pair() {
  const alice = await peer('Alice', undefined, zipDocument(para(run('Alpha')) + para(run('Beta'))));
  const bob = await peer('Bob', alice);
  type(bob, ' typed');
  sync(alice, bob);
  expect(plainText(await converged(alice, bob))).toBe(GOOD);
  return { alice, bob };
}

function type(at: Peer, text: string) {
  caret(at, 0, 5);
  expect(at.editor.exec({ type: 'insertText', text }).ok).toBe(true);
}

/** Make one paragraph record unreadable. The result puts the record back. */
function breakParagraph(at: Peer): () => void {
  for (const record of recordsOf({ room: at }).getMap<Y.Map<unknown>>(PACKAGE_NODES_KEY).values()) {
    const field = record.has(NODE_SHELL_FIELD) ? NODE_SHELL_FIELD : NODE_INITIAL_SHELL_FIELD;
    const shell = record.get(field);
    if (typeof shell !== 'string' || unpackNodeShell(shell).localName !== 'p') continue;
    at.ydoc.transact(() => record.set(field, 42));
    return () => at.ydoc.transact(() => record.set(field, shell));
  }
  throw new Error('no paragraph in shared state');
}

/** Write more parts than a room may hold. */
function floodParts(at: Peer) {
  at.ydoc.transact(() => {
    const parts = recordsOf({ room: at }).getMap<Y.Map<unknown>>(PACKAGE_PARTS_KEY);
    for (let index = 0; index < 600; index += 1)
      parts.set(
        `/word/flood${index}.xml`,
        makePartEntry(`f${index}`, asLogicalId('AAAAAAAA'), 'application/xml')
      );
  });
}

/** The editor refuses work, and still saves the last good document. */
async function expectLastGoodDocument(at: Peer) {
  expect(at.session.status()).toBe('error');
  caret(at, 0, 0);
  expect(at.editor.exec({ type: 'insertText', text: 'x' }).ok).toBe(false);
  expect(at.editor.exec({ type: 'undo' }).ok).toBe(false);
  expect(plainText(await savedXml(at))).toBe(GOOD);
  const reopened = await peer('Reader', undefined, new Uint8Array(await at.editor.save()));
  expect(plainText(await savedXml(reopened))).toBe(GOOD);
}

test('a replica that waits to recover saves its last good document, then edits again', async () => {
  const { alice, bob } = await pair();
  const restore = breakParagraph(alice);
  sync(alice, bob);
  expect(bob.session.statusSnapshot().recovering).toBe(true);
  await expectLastGoodDocument(bob);

  restore();
  sync(alice, bob);
  expect(bob.session.status()).toBe('ready');
  type(bob, '!');
  sync(alice, bob);
  expect(plainText(await converged(alice, bob))).toBe('Alpha! typedBeta');
});

test('a replica with a terminal error saves its last good document', async () => {
  const { alice, bob } = await pair();
  floodParts(alice);
  sync(alice, bob);
  const { reason, recovering } = bob.session.statusSnapshot();
  expect(reason?.code).toBe('too-many-parts');
  expect(recovering).toBe(false);
  await expectLastGoodDocument(bob);

  // A later edit in the room does not replace the document that this replica kept.
  bob.session.setTransportStatus('disconnected');
  bob.session.setTransportStatus('ready');
  await expectLastGoodDocument(bob);
});

test('a provider error keeps the document, and a new replica joins the room', async () => {
  const { alice, bob } = await pair();
  const state = Y.encodeStateAsUpdate(bob.ydoc);
  bob.session.setTransportStatus('error', 'room-generation-changed');
  await expectLastGoodDocument(bob);

  bob.destroy();
  const rejoined = await peer('Bob again', stored(state));
  type(rejoined, '!');
  sync(alice, rejoined);
  expect(plainText(await converged(alice, rejoined))).toBe('Alpha! typedBeta');
});
