/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The join anchor a peer writes on a removed paragraph is untrusted: only well-formed values
// with a sequence in range and a safe-integer client and clock name a character.
import { expect, test } from 'bun:test';
import * as Y from 'yjs';
import { NODE_JOINED_AFTER_FIELD, nodeRecordJoinedAfter } from '../document/schema';

function record(value: unknown): Y.Map<unknown> {
  const doc = new Y.Doc();
  const map = doc.getMap<Y.Map<unknown>>('nodes');
  const node = new Y.Map<unknown>();
  map.set('p', node);
  node.set(NODE_JOINED_AFTER_FIELD, value);
  return node;
}

test('a join anchor names a sequence and a character, or a sequence alone', () => {
  expect(nodeRecordJoinedAfter(record('2~5:17'))).toEqual({ sequence: 2, identity: '5:17' });
  expect(nodeRecordJoinedAfter(record('3~'))).toEqual({ sequence: 3, identity: null });
});

test('a malformed join anchor names nothing', () => {
  for (const value of [
    'oops',
    '0~5:17',
    '1000001~5:17',
    '1~5',
    '1~5:17:3',
    '~5:17',
    '1~9999999999999999:1',
    '1~1:9999999999999999',
    `1~${'1'.repeat(17)}:1`,
    42,
  ])
    expect(nodeRecordJoinedAfter(record(value))).toBeNull();
});
