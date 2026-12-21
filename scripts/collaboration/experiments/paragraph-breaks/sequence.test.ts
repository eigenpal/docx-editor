import { expect, test } from 'bun:test';
import * as Y from 'yjs';
import { orders, scenarios, partial, populated, play, permittedResults } from './cases.ts';
import { Writer, replay, seed } from './sequence.ts';

for (const delivery of ['normal', 'reverse-duplicate', 'merged'] as const) {
  for (const ids of orders) {
    for (const scenario of [...scenarios, ...partial, ...populated]) {
      test(`${scenario.name}, Alice=${ids.alice}, ${delivery}`, () => {
        const actual = replay(scenario, ids, 'retain', delivery);
        expect(permittedResults(scenario)).toContainEqual(actual);
        if (scenario.bobFirst && delivery !== 'normal') {
          expect(actual).toEqual(replay(scenario, ids, 'retain', 'normal'));
        }
      });
    }
  }
}

test('deleting a shared break loses the other join on the first undo', () => {
  const identical = scenarios.find((s) => s.name === 'identical joins')!;
  for (const ids of orders) {
    const actual = replay(identical, ids, 'erase', 'normal');
    expect(actual.joined).toEqual(identical.joined);
    expect(actual.undone).toEqual(identical.seed);
    expect(actual.undone).not.toEqual(identical.undone);
  }
});

test('one join changes break visibility without rewriting either text span', () => {
  for (const length of [1, 1000, 100000]) {
    const a = new Writer(1, seed(['A', 'D'.repeat(length)]), 'retain');
    try {
      const before = Y.encodeStateVector(a.doc);
      const positions = [0, 2, length + 1].map((at) =>
        Y.createRelativePositionFromTypeIndex(a.text, at)
      );
      const typed = a.text.toDelta();
      a.apply(['join', 1]);
      expect(a.text.toDelta()).toEqual(typed);
      expect(
        positions.map((point) => Y.createAbsolutePositionFromRelativePosition(point, a.doc)?.index)
      ).toEqual([0, 2, length + 1]);
      expect(Y.encodeStateAsUpdate(a.doc, before).length).toBeLessThan(64);
    } finally {
      a.close();
    }
  }
});

// Undo restores the original sides and preserves edits inside the right span.
test('undo keeps an insertion inside the text it continued', () => {
  const bytes = seed(['A', '', 'D']);
  const a = new Writer(1, bytes, 'retain');
  const b = new Writer(2, bytes, 'retain');
  try {
    a.apply(['type', 1, 0, 'XY']);
    b.apply(['join', 1]);
    a.deliver(b, 'normal');
    b.deliver(a, 'normal');
    a.apply(['type', 0, 2, '!']);
    a.deliver(b, 'normal');
    expect(b.paragraphs()).toEqual(['AX!Y', 'D']);
    b.undo();
    b.deliver(a, 'normal');
    expect(a.paragraphs()).toEqual(['A', 'X!Y', 'D']);
    expect(b.paragraphs()).toEqual(a.paragraphs());
    expect(a.paragraphs()).not.toEqual(['AX!Y', '', 'D']);
  } finally {
    a.close();
    b.close();
  }
});

// The last writer doesn't see either join. Replaying a full update twice also
// checks that marker visibility does not depend on transport deduplication.
for (const alice of [1, 2, 3])
  for (const bob of [1, 2, 3]) {
    if (alice === bob) continue;
    const carol = 6 - alice - bob;
    for (const first of ['a', 'b']) {
      test(`offline third writer, A=${alice}, B=${bob}, C=${carol}, delivers to ${first} first`, () => {
        const bytes = seed(['P', 'A', '', '', 'D']);
        const a = new Writer(alice, bytes, 'retain');
        const b = new Writer(bob, bytes, 'retain');
        const c = new Writer(carol, bytes, 'retain');
        const peers = first === 'a' ? [a, b] : [b, a];
        const exchange = () => {
          for (const peer of peers) {
            const delayed = Y.encodeStateAsUpdate(c.doc);
            Y.applyUpdate(peer.doc, delayed, 'relay');
            Y.applyUpdate(peer.doc, delayed, 'relay');
            Y.applyUpdate(c.doc, Y.encodeStateAsUpdate(peer.doc), 'relay');
          }
          for (const peer of peers) Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(c.doc), 'relay');
        };
        const check = (expected: string[]) => {
          exchange();
          const late = new Writer(9, Y.encodeStateAsUpdate(c.doc), 'retain');
          try {
            for (const writer of [a, b, c, late]) expect(writer.paragraphs()).toEqual(expected);
          } finally {
            late.close();
          }
        };
        try {
          c.apply(['type', 2, 0, 'X']);
          c.apply(['type', 3, 0, 'Y']);
          a.apply(['join', 2]);
          a.deliver(b, 'normal');
          expect(b.paragraphs()).toEqual(['P', 'A', '', 'D']);
          b.apply(['join', 1]);
          expect(b.paragraphs()).toEqual(['PA', '', 'D']);
          b.apply(['join', 1]);
          expect(b.paragraphs()).toEqual(['PA', 'D']);
          b.deliver(a, 'reverse-duplicate');
          check(['PAXY', 'D']);
          b.undo();
          check(['PAX', 'Y', 'D']);
          b.redo();
          check(['PAXY', 'D']);
          c.undo();
          check(['PAX', 'D']);
          c.redo();
          check(['PAXY', 'D']);
        } finally {
          a.close();
          b.close();
          c.close();
        }
      });
    }
  }

test('equal characters retain four separate positions when readers can no longer distinguish the paragraphs', () => {
  const s = scenarios.find((item) => item.name === 'equal text on both sides')!;
  const bytes = seed(s.seed);
  const a = new Writer(1, bytes, 'retain');
  const b = new Writer(2, bytes, 'retain');
  try {
    for (const edit of s.alice) a.apply(edit);
    const indices = [2, 3, 5, 6];
    const points = indices.map((pos) => Y.createRelativePositionFromTypeIndex(a.text, pos));
    expect(new Set(points.map((p) => JSON.stringify(p.item))).size).toBe(4);
    for (const edit of s.bob) b.apply(edit);
    b.deliver(a, 'reverse-duplicate');
    a.deliver(b, 'normal');
    expect(b.paragraphs()).toEqual(s.joined);
    expect(
      points.map((p) => Y.createAbsolutePositionFromRelativePosition(p, b.doc)?.index)
    ).toEqual(indices);
  } finally {
    a.close();
    b.close();
  }
});

for (const ids of orders) {
  for (const author of ['Alice', 'Bob']) {
    test(`${author} splits previously joined text, Alice=${ids.alice}`, () => {
      const bytes = seed(['', 'DE']);
      const a = new Writer(ids.alice, bytes, 'retain');
      const b = new Writer(ids.bob, bytes, 'retain');
      const editor = author === 'Alice' ? a : b;
      const check = (expected: string[]) => {
        a.deliver(b, 'reverse-duplicate');
        b.deliver(a, 'normal');
        const late = new Writer(9, Y.encodeStateAsUpdate(a.doc), 'retain');
        try {
          for (const reader of [a, b, late]) expect(reader.paragraphs()).toEqual(expected);
        } finally {
          late.close();
        }
      };
      try {
        a.apply(['type', 0, 0, '01']);
        b.apply(['join', 1]);
        check(['01DE']);
        editor.apply(['split', 0, 1]);
        check(['0', '1DE']);
        editor.undo();
        check(['01DE']);
        editor.redo();
        check(['0', '1DE']);
        a.apply(['type', 0, 1, 'a']);
        b.apply(['type', 1, 0, 'b']);
        check(['0a', 'b1DE']);
      } finally {
        a.close();
        b.close();
      }
    });
  }
}

for (const ids of orders) {
  for (const scenario of partial.filter((s) => s.name.startsWith('restore the joined break'))) {
    test(`independent undo after ${scenario.name}, Alice=${ids.alice}`, () => {
      const bytes = seed(scenario.seed);
      const a = new Writer(ids.alice, bytes, 'retain');
      const b = new Writer(ids.bob, bytes, 'retain');
      const joined = [scenario.seed.join('')];
      const check = (expected: string[]) => {
        a.deliver(b, 'reverse-duplicate');
        b.deliver(a, 'normal');
        expect(a.paragraphs()).toEqual(expected);
        expect(b.paragraphs()).toEqual(expected);
      };
      try {
        b.apply(['join', 1]);
        check(joined);
        a.apply(['split', 0, scenario.seed[0]!.length]);
        check(scenario.seed);
        b.undo();
        check(scenario.seed);
        // Bob has no active join. Withdrawing the split cannot hide the break.
        a.undo();
        check(scenario.seed);
        a.redo();
        check(scenario.seed);
        b.redo();
        check(scenario.seed);
        // Bob's join is active again. Alice's undo now exposes that join.
        a.undo();
        check(joined);
        a.redo();
        check(scenario.seed);
      } finally {
        a.close();
        b.close();
      }
    });
  }
}

test('a wrong first delivery stops later commands and identifies the failing step', () => {
  const s = partial.find((item) => item.name === 'split inside/A/separate/x')!;
  const commands: string[] = [];
  const attempt = play(
    s,
    () => commands.push('Alice'),
    () => commands.push('Bob'),
    () => ['A', 'DE']
  );
  expect(attempt).toEqual({ ready: false, result: { received: ['A', 'DE'] } });
  expect(commands).toEqual(['Alice', 'Bob']);
});

test('each schedule has a unique replay name and a valid first delivery', () => {
  const all = [...scenarios, ...partial, ...populated];
  expect(new Set(all.map(({ name }) => name)).size).toBe(all.length);
  for (const s of all) {
    if (!s.delivery) continue;
    const { aliceSteps, bobSteps, to } = s.delivery;
    const [sent, received] = to === 'alice' ? [bobSteps, aliceSteps] : [aliceSteps, bobSteps];
    expect(sent).toBeGreaterThan(0);
    expect(sent).toBeLessThanOrEqual(to === 'alice' ? s.bob.length : s.alice.length);
    expect(received).toBeGreaterThanOrEqual(0);
    expect(received).toBeLessThan(to === 'alice' ? s.alice.length : s.bob.length);
  }
});
