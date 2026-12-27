import { expect, setSystemTime, test } from 'bun:test';
import {
  createPeerHarness,
  zipDocument,
} from '@docx-editor.dev/pro/collaboration/__tests__/document-peer-support.ts';
import { orders } from './cases.ts';
import { apply, compareReaders, documentBody, mount } from './editor.ts';

// PB-28. Removing the break between two w:p elements (CT_P, ECMA-376 Part 1
// §17.3.1.22) must preserve the order of w:t (CT_Text, §17.3.3.31) in w:r
// (CT_R, §17.3.2.25). Undo can restore the right text and leave the next
// insertion in the wrong place. Check each key without resetting the caret.
type Writer = ReturnType<typeof mount>['editor'];

async function play(
  ids: (typeof orders)[number],
  seed: string[],
  run: (
    a: Writer,
    b: Writer,
    read: (label: string, expected: string[]) => Promise<void>
  ) => Promise<void>
) {
  const harness = createPeerHarness('type-after-undo', { offlineEditing: true }, ids);
  const pair = await harness.pair(zipDocument(documentBody(seed)));
  const alice = mount(pair.alice, 'Alice');
  const bob = mount(pair.bob, 'Bob');
  async function read(label: string, expected: string[]) {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
    const peer = await harness.joinDetached(pair.alice, 'fresh');
    const fresh = mount(peer, 'Fresh');
    try {
      const { paragraphs } = await compareReaders(label, [alice, bob], fresh);
      expect(paragraphs, label).toEqual(expected);
    } finally {
      fresh.close();
      harness.leave(peer);
    }
  }
  try {
    await run(alice.editor, bob.editor, read);
  } finally {
    setSystemTime();
    alice.close();
    bob.close();
    harness.cleanup();
  }
}

// Advance the clock to prevent time-based grouping of consecutive commands.
function step() {
  setSystemTime(new Date(Date.now() + 5000));
}

function history(editor: Writer, type: 'undo' | 'redo', label: string = type) {
  step();
  expect(editor.exec({ type }).ok, label).toBe(true);
}

function typeKeys(editor: Writer, text: string, offset: number, keys: string) {
  const surface = editor.surface!;
  const point = { paragraphId: surface.session.paragraphIds()[0]!, offset };
  surface.setSelection({ anchor: point, head: point });
  let typed = '';
  for (const key of keys) {
    step();
    expect(editor.exec({ type: 'insertText', text: key }).ok).toBe(true);
    typed += key;
    const first = text.slice(0, offset) + typed + text.slice(offset);
    expect(surface.session.bodyText().split('\n')[0], 'after ' + typed).toBe(first);
  }
}

for (const ids of orders) {
  const label = `PB-28 Alice=${ids.alice}, Bob=${ids.bob}`;
  for (const second of ['join', 'split'] as const) {
    for (const who of ['Alice', 'Bob']) {
      for (const offset of [0, 1, 2, 3, 4]) {
        test(`${label}, undo ${second}, ${who} types at ${offset}`, async () => {
          await play(ids, ['AB', 'CD', 'E'], async (alice, bob, read) => {
            apply(bob, ['join', 1]);
            await read('first join', ['ABCD', 'E']);
            step();
            apply(bob, second === 'join' ? ['join', 1] : ['split', 0, 3]);
            await read(second, second === 'join' ? ['ABCDE'] : ['ABC', 'D', 'E']);
            history(bob, 'undo');
            await read('restored', ['ABCD', 'E']);
            const author = who === 'Alice' ? alice : bob;
            typeKeys(author, 'ABCD', offset, 'xy');
            const atGap = (keys: string) => [
              'ABCD'.slice(0, offset) + keys + 'ABCD'.slice(offset),
              'E',
            ];
            await read('two keys', atGap('xy'));
            history(author, 'undo');
            await read('undo y', atGap('x'));
            history(author, 'redo');
            await read('redo y', atGap('xy'));
          });
        }, 60000);
      }
    }
  }

  // The author of Enter undoes first, at the original break or inside CD.
  for (const cut of [2, 3]) {
    const requirement = cut === 2 ? 'PB-05' : 'PB-28';
    const actors = `Alice=${ids.alice}, Bob=${ids.bob}`;
    test(`${requirement} ${actors}, Bob undoes his split at ${cut} before Alice undoes her join`, async () => {
      await play(ids, ['AB', 'CD'], async (alice, bob, read) => {
        const split = cut === 2 ? ['AB', 'CD'] : ['ABC', 'D'];
        apply(alice, ['join', 1]);
        await read('join', ['ABCD']);
        step();
        apply(bob, ['split', 0, cut]);
        await read('split', split);
        history(bob, 'undo', 'Bob undoes his split');
        await read('undo split', ['ABCD']);
        history(alice, 'undo', 'Alice undoes her join');
        await read('undo join', ['AB', 'CD']);
        history(alice, 'redo', 'Alice redoes her join');
        await read('redo join', ['ABCD']);
        history(bob, 'redo', 'Bob redoes his split');
        await read('redo split', split);
      });
    }, 60000);
  }

  test(`${label}, split before a peer's insertion at the join`, async () => {
    await play(ids, ['Hello', 'world'], async (alice, bob, read) => {
      apply(alice, ['join', 1]);
      await read('join', ['Helloworld']);
      step();
      apply(bob, ['type', 0, 5, '_']);
      await read('insert at join', ['Hello_world']);
      step();
      apply(alice, ['split', 0, 2]);
      await read('split', ['He', 'llo_world']);
      history(alice, 'undo', 'Alice undoes her split');
      await read('undo split', ['Hello_world']);
      history(alice, 'redo', 'Alice redoes her split');
      await read('redo split', ['He', 'llo_world']);
    });
  }, 60000);

  test(`${label}, delete the complete prefix after a split`, async () => {
    await play(ids, ['AB', 'CD'], async (alice, bob, read) => {
      apply(alice, ['join', 1]);
      await read('join', ['ABCD']);
      step();
      apply(bob, ['split', 0, 1]);
      await read('split', ['A', 'BCD']);
      step();
      apply(bob, ['erase', 1, 1]);
      await read('delete B', ['A', 'CD']);
      step();
      expect(bob.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
      await read('type at the deletion', ['A', 'xCD']);
      history(bob, 'undo', 'Bob undoes his typing');
      await read('undo typing', ['A', 'CD']);
      history(bob, 'undo', 'Bob undoes his deletion');
      await read('undo deletion', ['A', 'BCD']);
      history(bob, 'redo', 'Bob redoes his deletion');
      await read('redo deletion', ['A', 'CD']);
      history(bob, 'redo', 'Bob redoes his typing');
      await read('redo typing', ['A', 'xCD']);
    });
  }, 60000);

  test(`${label}, restore a deleted prefix after a peer's split`, async () => {
    await play(ids, ['A', 'BC'], async (alice, bob, read) => {
      apply(alice, ['join', 1]);
      await read('join', ['ABC']);
      step();
      apply(alice, ['erase', 0, 1]);
      await read('delete A', ['BC']);
      step();
      apply(bob, ['split', 0, 1]);
      await read('split', ['B', 'C']);
      history(alice, 'undo', 'Alice undoes her deletion');
      await read('undo deletion', ['AB', 'C']);
      history(alice, 'redo', 'Alice redoes her deletion');
      await read('redo deletion', ['B', 'C']);
    });
  }, 60000);

  test(`${label}, undo the middle join after joining the first paragraph`, async () => {
    await play(ids, ['AB', 'CDE', 'FG'], async (alice, bob, read) => {
      apply(alice, ['join', 2]);
      await read('last join', ['AB', 'CDEFG']);
      step();
      apply(alice, ['split', 1, 2]);
      await read('split', ['AB', 'CD', 'EFG']);
      step();
      apply(bob, ['join', 2]);
      await read('middle join', ['AB', 'CDEFG']);
      step();
      apply(alice, ['join', 1]);
      await read('first join', ['ABCDEFG']);
      history(bob, 'undo', 'Bob undoes his middle join');
      await read('undo middle join', ['ABCD', 'EFG']);
      history(bob, 'redo', 'Bob redoes his middle join');
      await read('redo middle join', ['ABCDEFG']);
    });
  }, 60000);

  // Split at either former break, or inside the middle source. A correct split
  // can still send the next key to the paragraph on the left.
  for (const first of [1, 2]) {
    for (const [cut, offset] of [
      [2, 1],
      [3, 1],
      [4, 1],
      [3, 0],
    ] as const) {
      for (const who of ['Alice', 'Bob']) {
        test(`${label}, join break ${first} first, ${who} splits at ${cut} and types at ${offset}`, async () => {
          await play(ids, ['AB', 'CD', 'EF'], async (alice, bob, read) => {
            apply(bob, ['join', first]);
            await read('first join', first === 1 ? ['ABCD', 'EF'] : ['AB', 'CDEF']);
            step();
            apply(bob, ['join', 1]);
            await read('both joins', ['ABCDEF']);
            const author = who === 'Alice' ? alice : bob;
            const left = 'ABCDEF'.slice(0, cut);
            const right = 'ABCDEF'.slice(cut);
            const expected = (keys: string) => [
              left,
              right.slice(0, offset) + keys + right.slice(offset),
            ];
            step();
            apply(author, ['split', 0, cut]);
            await read('split', [left, right]);
            step();
            if (offset === 0) {
              // Type at the caret left by Enter without setting a selection.
              expect(author.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
            } else {
              apply(author, ['type', 1, offset, 'x']);
            }
            await read('first key', expected('x'));
            // Continue at the caret left by x.
            step();
            expect(author.exec({ type: 'insertText', text: 'y' }).ok).toBe(true);
            await read('second key', expected('xy'));
            history(author, 'undo');
            await read('undo y', expected('x'));
            history(author, 'redo');
            await read('redo y', expected('xy'));
          });
        }, 60000);
      }
    }
  }

  // PB-29. Delete all text from the first w:p (CT_P, ECMA-376 Part 1
  // §17.3.1.22). A w:r (CT_R, §17.3.2.25) from the second paragraph
  // still supplies visible w:t (CT_Text, §17.3.3.31).
  for (const [first, middle, last, prefix] of [
    ['A', 'B', 'C', 'A'],
    ['One ', 'two ', 'three', 'One '],
    ['AB', 'BC', 'D', 'ABB'],
  ] as const) {
    for (const undoFirst of ['deletion', 'second join']) {
      const name = `PB-29 Alice=${ids.alice}, Bob=${ids.bob}, delete ${JSON.stringify(prefix)}, undo ${undoFirst} first`;
      test(
        name,
        async () => {
          await play(ids, [first, middle, last], async (alice, bob, read) => {
            const joined = first + middle;
            expect(joined.slice(0, prefix.length), 'selected text').toBe(prefix);
            const remaining = joined.slice(prefix.length);
            expect(remaining.length, 'text before the second join').toBeGreaterThan(0);
            apply(alice, ['join', 1]);
            await read('first join', [joined, last]);
            step();
            const surface = bob.surface!;
            const paragraphId = surface.session.paragraphIds()[0]!;
            surface.setSelection({
              anchor: { paragraphId, offset: 0 },
              head: { paragraphId, offset: prefix.length },
            });
            expect(bob.exec({ type: 'deleteText' }).ok).toBe(true);
            await read('delete prefix', [remaining, last]);
            step();
            apply(alice, ['join', 1]);
            await read('second join', [remaining + last]);

            if (undoFirst === 'deletion') {
              history(bob, 'undo', 'Bob undoes the deletion');
              await read('restore prefix', [joined + last]);
              history(alice, 'undo', 'Alice undoes the second join');
              await read('restore break', [joined, last]);
              history(alice, 'redo', 'Alice redoes the second join');
              await read('remove break', [joined + last]);
              history(bob, 'redo', 'Bob redoes the deletion');
            } else {
              history(alice, 'undo', 'Alice undoes the second join');
              await read('restore break', [remaining, last]);
              history(bob, 'undo', 'Bob undoes the deletion');
              await read('restore prefix', [joined, last]);
              history(bob, 'redo', 'Bob redoes the deletion');
              await read('delete prefix again', [remaining, last]);
              history(alice, 'redo', 'Alice redoes the second join');
            }
            await read('both redone', [remaining + last]);
          });
        },
        60000
      );
    }
  }

  test(`${label}, join the last break first, undo around a peer's word`, async () => {
    await play(ids, ['One ', 'two ', 'three'], async (alice, bob, read) => {
      apply(bob, ['join', 2]);
      await read('last break', ['One ', 'two three']);
      step();
      apply(bob, ['join', 1]);
      await read('both breaks', ['One two three']);
      typeKeys(alice, 'One two three', 8, 'big ');
      await read('word', ['One two big three']);
      history(bob, 'undo');
      await read('restore first break', ['One ', 'two big three']);
      history(bob, 'redo');
      await read('rejoin', ['One two big three']);
    });
  }, 60000);
}
