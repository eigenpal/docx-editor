/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The join anchor a peer writes on a removed paragraph is untrusted: only well-formed values
// with a sequence in range and a safe-integer client and clock name a character.
import { expect, spyOn, test } from 'bun:test';
import { AdoptionIndex } from '../document/registry-adoption.ts';
import * as Y from 'yjs';
import { asLogicalId } from '../document/identity.ts';
import { TextJoinTargets } from '../document/text-join-target.ts';
import {
  NODE_JOINED_AFTER_FIELD,
  NODE_REPLACED_BY_FIELD,
  NODE_DELETED_FIELD,
  nodeRecordJoinedAfter,
} from '../document/schema';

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

test('a cycle of empty joins stops and an updated chain drops obsolete dependencies', () => {
  const a = asLogicalId('a');
  const b = asLogicalId('b');
  const c = asLogicalId('c');
  const destinations = new Map([
    [a, b],
    [b, a],
  ]);
  const joins = new TextJoinTargets(
    (id) => {
      const paragraph = destinations.get(id);
      return paragraph ? { paragraph, atStart: true, joinRank: [1, 2, 3] } : null;
    },
    (id) => id !== c
  );
  expect(joins.update(a, true)).toBeNull();
  destinations.set(b, c);
  expect(joins.update(a, true)).toEqual({
    paragraph: c,
    atStart: true,
    joinRank: [1, 2, 3, 1, 2, 3],
  });
  expect(joins.sourcesOf(b)?.has(a)).toBe(true);
  destinations.set(a, c);
  expect(joins.update(a, true)?.paragraph).toBe(c);
  expect(joins.sourcesOf(b)).toBeUndefined();
  joins.update(a, false);
  expect(joins.sourcesOf(c)).toBeUndefined();
});

test('a named join follows only recorded joins and drops old destinations on undo', () => {
  const input = asLogicalId('input');
  const middle = asLogicalId('middle');
  const survivor = asLogicalId('survivor');
  const near = { paragraph: middle, anchors: ['1:2'], atStart: false, joinRank: [1, 2, 3] };
  const far = { paragraph: survivor, anchors: ['4:5'], atStart: false, joinRank: [2, 3, 4] };
  const records = new Map([[input, near]]);
  const joins = new TextJoinTargets(
    (id) => records.get(id) ?? null,
    (id) => id !== survivor
  );
  // Without a second join, a live copy of the original letter can still name its location.
  expect(joins.update(input, true)).toEqual(near);
  records.set(middle, { ...far, joinRank: [0, 3, 4] });
  expect(joins.update(input, true)).toEqual(near);
  records.set(middle, far);
  expect(joins.update(input, true)).toEqual({
    paragraph: survivor,
    anchors: ['1:2', '4:5'],
    atStart: false,
    joinRank: [2, 3, 4, 1, 2, 3],
  });
  expect(joins.sourcesOf(survivor)?.has(input)).toBe(true);
  records.delete(middle);
  expect(joins.update(input, true)).toEqual(near);
  expect(joins.sourcesOf(survivor)).toBeUndefined();
  records.set(middle, { ...far, paragraph: input });
  expect(joins.update(input, true)).toBeNull();
});

test('a long chain of named joins stops at the same limit as empty joins', () => {
  let reads = 0;
  const joins = new TextJoinTargets(
    () => {
      reads++;
      return {
        paragraph: asLogicalId('p' + reads),
        atStart: false,
        anchors: ['1:2'],
        joinRank: [1, 2, 3],
      };
    },
    () => true
  );
  expect(joins.update(asLogicalId('source'), true)).toBeNull();
  expect(reads).toBeLessThanOrEqual(65);
});

test('indexing empty paragraph joins reads each record a bounded number of times', () => {
  const doc = new Y.Doc();
  const nodes = doc.getMap<Y.Map<unknown>>('nodes');
  const indexes = new AdoptionIndex(nodes, {
    kindOf: () => 'paragraph',
    isTombstoned: () => false,
    listersOf: () => [],
  });
  const count = 64;
  for (let i = 0; i < count; i++) {
    const node = new Y.Map<unknown>();
    nodes.set('p' + i, node);
    node.set(NODE_DELETED_FIELD, true);
    node.set(NODE_REPLACED_BY_FIELD, 'survivor');
    node.set(NODE_JOINED_AFTER_FIELD, `${i + 1}~1:37`);
  }
  const reads = spyOn(nodes, 'get');
  try {
    for (const id of nodes.keys()) indexes.sync(asLogicalId(id));
    const owner = asLogicalId('survivor');
    expect(indexes.adoptees.size).toBe(0);
    expect(indexes.lastSequence(owner, '1:37')).toBe(count);
    expect(indexes.lastSequence(asLogicalId('moved'), '1:37')).toBe(count);
    expect(reads.mock.calls.length).toBeLessThanOrEqual(count * 3);
    const last = asLogicalId('p' + (count - 1));
    nodes.get(last)!.set(NODE_JOINED_AFTER_FIELD, '1~');
    indexes.sync(last);
    expect(indexes.lastSequence(owner, '1:37')).toBe(count - 1);
    expect(indexes.lastSequence(owner, null)).toBe(1);
    nodes.get(last)!.delete(NODE_DELETED_FIELD);
    indexes.sync(last);
    expect(indexes.lastSequence(owner, null)).toBe(0);
    reads.mockClear();
    for (let i = count - 2; i >= 0; i--) {
      const id = asLogicalId('p' + i);
      const node = nodes.get(id)!;
      node.delete(NODE_DELETED_FIELD);
      node.delete(NODE_REPLACED_BY_FIELD);
      indexes.sync(id);
      expect(indexes.lastSequence(owner, '1:37')).toBe(i);
    }
    expect(reads.mock.calls.length).toBeLessThanOrEqual(count * 3);
  } finally {
    reads.mockRestore();
  }
});

test('out-of-order joins, edits, and removals preserve the largest surviving sequence', () => {
  const doc = new Y.Doc();
  const nodes = doc.getMap<Y.Map<unknown>>('nodes');
  const owner = asLogicalId('survivor');
  const changed: string[] = [];
  const index = new AdoptionIndex(nodes, {
    kindOf: () => 'paragraph',
    isTombstoned: () => false,
    listersOf: () => [],
    boundariesChanged: (id) => changed.push(id),
  });
  const expected = new Map<number, number>();
  for (let step = 0; step < 190; step++) {
    const n = (step * 47) % 97;
    const id = asLogicalId('p' + n);
    if (!nodes.has(id)) nodes.set(id, new Y.Map<unknown>());
    const node = nodes.get(id)!;
    node.set(NODE_DELETED_FIELD, true);
    node.set(NODE_REPLACED_BY_FIELD, owner);
    const sequence = (step % 19) + 1;
    node.set(NODE_JOINED_AFTER_FIELD, sequence + '~');
    index.sync(id);
    expected.set(n, sequence);
    expect(index.lastSequence(owner, null)).toBe(Math.max(...expected.values()));
  }
  expect(changed).toEqual([owner]);
  for (let step = 0; step < 97; step++) {
    const n = (step * 13) % 97;
    const id = asLogicalId('p' + n);
    nodes.delete(id);
    index.sync(id);
    expected.delete(n);
    expect(index.lastSequence(owner, null)).toBe(Math.max(0, ...expected.values()));
  }
  expect(changed).toEqual([owner, owner]);
});

test('moving an anchor updates each owner without discarding other sources at that boundary', () => {
  const doc = new Y.Doc();
  const nodes = doc.getMap<Y.Map<unknown>>('nodes');
  const first = asLogicalId('first');
  const second = asLogicalId('second');
  const changed: string[] = [];
  const index = new AdoptionIndex(nodes, {
    kindOf: () => 'paragraph',
    isTombstoned: () => false,
    listersOf: () => [],
    boundariesChanged: (id) => changed.push(id),
  });
  const a = asLogicalId('a');
  const b = asLogicalId('b');
  for (const id of [a, b]) {
    const node = new Y.Map<unknown>();
    nodes.set(id, node);
    node.set(NODE_DELETED_FIELD, true);
    node.set(NODE_REPLACED_BY_FIELD, first);
    node.set(NODE_JOINED_AFTER_FIELD, '1~1:37');
    index.sync(id);
  }
  expect(changed).toEqual([first]);
  nodes.get(a)!.set(NODE_REPLACED_BY_FIELD, second);
  index.sync(a);
  expect(index.boundariesOf(first)?.has('1:37')).toBe(true);
  expect(index.boundariesOf(second)?.has('1:37')).toBe(true);
  expect(changed).toEqual([first, second]);
  nodes.get(b)!.set(NODE_JOINED_AFTER_FIELD, 'invalid');
  index.sync(b);
  expect(index.boundariesOf(first)).toBeUndefined();
  expect(index.lastSequence(second, '1:37')).toBe(1);
  expect(changed).toEqual([first, second, first]);
  index.reset();
  expect(index.boundariesOf(second)).toBeUndefined();
  doc.destroy();
});
