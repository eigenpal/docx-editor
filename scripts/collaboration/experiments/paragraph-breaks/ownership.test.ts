// Restoring the break of an empty paragraph after someone edited the joined text.
// The staged repair keeps the visible, edited text on the left. It returns an
// unseen insertion to the right. Neither a count nor one caret position identifies
// which characters the editor saw. The initial probes test this rejected alternative.
import { expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { histories, restoredOrders } from './history.ts';
import { checkRetainedHistory } from './history-model.ts';
import { seed, Writer } from './sequence.ts';

function characters(text: Y.Text) {
  const values = text.toDelta();
  assert.equal(values[0]?.insert, 'A');
  assert.equal(values[1]?.insert?.break, 'seed/1');
  assert.equal(values.length, 3);
  const suffix = values[2].insert;
  assert.equal(typeof suffix, 'string');
  return Array.from(suffix as string, (value, offset) => {
    const index = offset + 2;
    const id = Y.createRelativePositionFromTypeIndex(text, index).item!;
    return { value, index, id: id.client + ':' + id.clock };
  });
}

// Keep IDs in a map for this small experiment. A real implementation must bound
// and compress ranges, preserve mark and embed ownership, and support repeated edits.
function rememberEdit(writer: Writer) {
  const record = writer.doc.getMap('observed');
  const end = Y.createRelativePositionFromTypeIndex(writer.text, writer.text.length, -1);
  writer.doc.transact(() => {
    record.set('end', Y.encodeRelativePosition(end));
    record.set(
      'ids',
      characters(writer.text).map((token) => token.id)
    );
  });
}

function restored(writer: Writer) {
  const record = writer.doc.getMap('observed');
  const gap = Y.createAbsolutePositionFromRelativePosition(
    Y.decodeRelativePosition(record.get('end') as Uint8Array),
    writer.doc
  )!;
  const seen = new Set(record.get('ids') as string[]);
  const tokens = characters(writer.text);
  const place = (left: (token: (typeof tokens)[number]) => boolean) => {
    const result = ['A', ''];
    for (const token of tokens) result[left(token) ? 0 : 1] += token.value;
    return result;
  };
  return {
    atGap: place((token) => token.index < gap.index),
    byIdentity: place((token) => seen.has(token.id)),
  };
}

for (const alice of [1, 2, 3])
  for (const bob of [1, 2, 3]) {
    if (alice === bob) continue;
    const carol = 6 - alice - bob;
    for (const timing of ['before', 'after'])
      for (const redo of [false, true]) {
        const label = `${timing} undo, author redo ${redo}, A=${alice}, B=${bob}, C=${carol}`;
        test(`alternative that keeps text on the left, unseen typing ${label}`, () => {
          const bytes = seed(['A', '']);
          const a = new Writer(alice, bytes, 'retain');
          const b = new Writer(bob, bytes, 'retain');
          const c = new Writer(carol, bytes, 'retain');
          const relay = (from: Writer, to: Writer) => {
            Y.applyUpdate(to.doc, Y.encodeStateAsUpdate(from.doc), 'relay');
          };
          try {
            a.apply(['type', 1, 0, 'XY']);
            c.apply(['type', 1, 0, 'Z']);
            b.apply(['join', 1]);
            relay(a, b);
            relay(b, a);
            expect(a.paragraphs()).toEqual(['AXY']);
            a.apply(['type', 0, 2, '!']);
            expect(a.paragraphs()).toEqual(['AX!Y']);
            rememberEdit(a);
            if (redo) {
              // Negative control. A saved set of raw Yjs item IDs misclassifies
              // an author's restored edit, although all the text is present.
              const prior = characters(a.text).find((token) => token.value === '!')!;
              a.undo();
              a.redo();
              const restoredEdit = characters(a.text).find((token) => token.value === '!')!;
              expect(restoredEdit.id).not.toBe(prior.id);
            }
            relay(a, b);
            if (timing === 'before') relay(c, b);
            b.undo();
            if (timing === 'after') relay(c, b);
            relay(b, a);
            relay(b, c);
            const late = new Writer(9, Y.encodeStateAsUpdate(b.doc), 'retain');
            try {
              for (const reader of [a, b, c, late]) {
                // The late insertion can sort before the observed text. One gap then
                // puts it on the wrong side, even when every reader sees the same gap.
                const { atGap, byIdentity } = restored(reader);
                expect(atGap).toEqual(carol < alice ? ['AZX!Y', ''] : ['AX!Y', 'Z']);
                expect(byIdentity).toEqual(
                  redo ? ['AXY', carol < alice ? 'Z!' : '!Z'] : ['AX!Y', 'Z']
                );
              }
            } finally {
              late.close();
            }
          } finally {
            a.close();
            b.close();
            c.close();
          }
        });
      }
  }

for (const scenario of histories()) {
  test('logical identities, ' + scenario.name, async () => {
    expect(await checkRetainedHistory(scenario)).toBeNull();
  });
}

test('a concurrent tie keeps its order when Z arrives before or after undo', async () => {
  const choices = new Map<string, string[]>();
  for (const scenario of histories()) {
    if (scenario.kind !== 'restoration') continue;
    const key = [scenario.action, scenario.alice, scenario.bob, scenario.carol].join('/');
    const orders = choices.get(key) ?? [];
    expect(await checkRetainedHistory(scenario, (order) => orders.push(order))).toBeNull();
    choices.set(key, orders);
  }
  expect(choices.size).toBe(18);
  for (const [key, orders] of choices) {
    expect(orders).toHaveLength(2);
    expect(
      restoredOrders(!key.startsWith('undo both')).some((choice) => choice === orders[0])
    ).toBe(true);
    expect(orders[0]).toBe(orders[1]!);
  }
});
