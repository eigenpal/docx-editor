import { expect, test } from 'bun:test';
import * as Y from 'yjs';
import {
  createPeerHarness,
  zipDocument,
} from '@docx-editor.dev/pro/collaboration/__tests__/document-peer-support.ts';
import { orders, populated, type Scenario } from './cases.ts';
import { apply, compareReaders, documentBody, mount } from './editor.ts';

// A break separates w:p elements (CT_P, ECMA-376 Part 1 §17.3.1.22).
// Edits affect the text in w:r (CT_R, §17.3.2.25) and w:t (CT_Text, §17.3.3.31).
// PB-01 checks the complete order in compare.ts. Continue past an ordering error
// here so that correcting it cannot mask a later change of paragraph ownership.
// Each side must still occur once. The unique X locates the same edit in either order.
function checkSides(paragraphs: string[], left: string, right: string, checkpoint: string) {
  expect(paragraphs, checkpoint).toHaveLength(2);
  expect(paragraphs[1], checkpoint).toBe('D');
  const text = paragraphs[0]!;
  expect(text, checkpoint).toContain(right);
  expect(text.replace(right, ''), checkpoint).toBe(left);
  return text.indexOf('X') + 1;
}

const edits = [
  ['start', 'ZA09', 'X!'],
  ['inside', 'A09', 'Xm!'],
] as const;

async function replay(
  scenario: Scenario,
  ids: (typeof orders)[number],
  first: 'Alice' | 'Bob',
  [position, left, right]: (typeof edits)[number]
) {
  const harness = createPeerHarness('inside-undo', { offlineEditing: true }, ids);
  const pair = await harness.pair(zipDocument(documentBody(scenario.seed)));
  const alice = mount(pair.alice, 'Alice');
  const bob = mount(pair.bob, 'Bob');
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const read = async (checkpoint: string, recipient?: 'alice' | 'bob') => {
    flush();
    const live = recipient ? [recipient === 'alice' ? alice : bob] : [alice, bob];
    const fresh = mount(
      await harness.joinDetached(pair[recipient ?? 'alice'], checkpoint),
      checkpoint
    );
    try {
      return (await compareReaders(checkpoint, live, fresh)).paragraphs;
    } finally {
      fresh.close();
    }
  };
  try {
    const setup = scenario.delivery?.aliceSteps ?? 0;
    for (const edit of scenario.alice.slice(0, setup)) {
      apply(alice.editor, edit);
      flush();
    }
    expect(await read('before')).toEqual(['A0', 'X', 'D']);
    pair.pause();
    for (const edit of scenario.alice.slice(setup)) {
      apply(alice.editor, edit);
      flush();
    }
    apply(bob.editor, ['join', 1]);
    flush();
    // Inspect the first recipient before the reply. Resuming the relay
    // delivers the queued updates again, which must leave that view intact.
    const from = first === 'Alice' ? 'alice' : 'bob';
    const to = first === 'Alice' ? 'bob' : 'alice';
    Y.applyUpdate(pair[to].ydoc, Y.encodeStateAsUpdate(pair[from].ydoc), 'relay');
    const received = await read('first delivery', to);
    const afterX = checkSides(received, 'A09', 'X!', 'first delivery');
    pair.resume();
    const joined = await read('joined');
    expect(joined, 'duplicate delivery').toEqual(received);
    const [at, letter] = position === 'start' ? ([0, 'Z'] as const) : ([afterX, 'm'] as const);
    apply(alice.editor, ['type', 0, at, letter]);
    const edited = await read('edited');
    checkSides(edited, left, right, 'edited');
    // Removing this insertion must recover the whole pre-edit sequence.
    // The independent order check still belongs to the PB-01 baseline.
    expect(edited[0]![at], 'insertion position').toBe(letter);
    expect(edited[0]!.replace(letter, ''), 'unrelated text moved').toBe(joined[0]);
    expect(bob.editor.exec({ type: 'undo' }).ok, 'undo join').toBe(true);
    expect(await read('undone'), 'undone').toEqual([left, right, 'D']);
    expect(bob.editor.exec({ type: 'redo' }).ok, 'redo join').toBe(true);
    const redone = await read('redone');
    if (redone[0] !== left + right) expect(redone, 'redo changed order').toEqual(edited);
    else expect(redone, 'redone').toEqual([left + right, 'D']);
    expect(bob.editor.exec({ type: 'undo' }).ok, 'undo join again').toBe(true);
    expect(await read('restored'), 'restored').toEqual([left, right, 'D']);
    apply(bob.editor, ['type', 0, left.length, 'b']);
    flush();
    apply(alice.editor, ['type', 1, right.length, 'a']);
    expect(await read('both sides'), 'both sides').toEqual([left + 'b', right + 'a', 'D']);
  } finally {
    alice.close();
    bob.close();
    harness.cleanup();
  }
}

for (const scenario of populated) {
  for (const ids of orders) {
    for (const first of ['Alice', 'Bob'] as const) {
      for (const edit of edits) {
        const name = `PB-01 ${scenario.name}, Alice=${ids.alice}, Bob=${ids.bob}`;
        test(
          `${name}, deliver ${first} first, edit ${edit[0] === 'start' ? 'at start' : 'inside'}, undo join`,
          () => replay(scenario, ids, first, edit),
          60_000
        );
      }
    }
  }
}
