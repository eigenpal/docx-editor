// One retained break, three actors, and an independent expectation at each
// checkpoint. The same commands run on the text model and on real editors.
export function* histories() {
  for (const alice of [1, 2, 3])
    for (const bob of [1, 2, 3]) {
      if (alice === bob) continue;
      const carol = 6 - alice - bob;
      for (const timing of ['before', 'after'] as const)
        for (const action of ['redo', 'undo second', 'undo both'] as const) {
          const name = `${action}, Z ${timing} undo, A=${alice}, B=${bob}, C=${carol}`;
          yield { name, alice, bob, carol, timing, action };
        }
    }
}

export type HistoryCase = ReturnType<typeof histories> extends Generator<infer T> ? T : never;

interface Author {
  join(): void;
  type(row: number, offset: number, value: string): void;
  undo(): void;
  redo(): void;
}

export async function replayHistory<T extends Author>(
  scenario: HistoryCase,
  a: T,
  b: T,
  c: T,
  send: (from: T, to: T) => void,
  read: (readers: T[]) => Promise<string[]>
) {
  const check = async (checkpoint: string, readers: T[], expected: string[]) => {
    const actual = await read(readers);
    return expected.length === actual.length && expected.every((p, i) => p === actual[i])
      ? null
      : { checkpoint, expected, actual };
  };

  a.type(1, 0, 'XY');
  c.type(1, 0, 'Z');
  b.join();
  send(a, b);
  send(b, a);
  const joined = await check('join', [a, b], ['AXY']);
  if (joined) return joined;
  a.type(0, 2, '!');
  if (scenario.action === 'redo') {
    a.undo();
    const removed = await check('author undo', [a], ['AXY']);
    if (removed) return removed;
    a.redo();
  } else {
    a.type(0, 3, '?');
    const second = await check('second edit', [a], ['AX!?Y']);
    if (second) return second;
    a.undo();
    if (scenario.action === 'undo both') a.undo();
  }
  send(a, b);
  const keepEdit = scenario.action !== 'undo both';
  const edited = await check('author history', [a, b], [keepEdit ? 'AX!Y' : 'AXY']);
  if (edited) return edited;

  if (scenario.timing === 'before') send(c, b);
  b.undo();
  if (scenario.timing === 'after') send(c, b);
  send(b, a);
  send(b, c);
  const left = keepEdit ? 'AX!Y' : 'A';
  // With both observations withdrawn, the two inserts share their original gap.
  const right = keepEdit ? 'Z' : scenario.carol < scenario.alice ? 'ZXY' : 'XYZ';
  const undone = await check('join undo', [a, b, c], [left, right]);
  if (undone) return undone;

  a.type(0, left.length, 'a');
  b.type(1, right.length, 'b');
  send(a, b);
  send(b, a);
  send(b, c);
  return check('edit both paragraphs', [a, b, c], [left + 'a', right + 'b']);
}
