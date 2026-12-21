// One retained break, three actors, and an independent expectation at each
// checkpoint. The same commands run on the text model and on real editors.
import { isDeepStrictEqual } from 'node:util';

const observations = [
  { edit: 'prefix', offset: 0, joined: 'qAXY', undone: ['qA', 'XY'] },
  { edit: 'seam', offset: 1, joined: 'AqXY', undone: ['Aq', 'XY'] },
  { edit: 'inside', offset: 2, joined: 'AXqY', undone: ['A', 'XqY'] },
  { edit: 'end', offset: 3, joined: 'AXYq', undone: ['A', 'XYq'] },
  { edit: 'delete', joined: 'AY', undone: ['A', 'Y'] },
  { edit: 'format', joined: 'AXY', undone: ['A', 'XY'] },
] as const;

export function* histories() {
  for (const alice of [1, 2, 3])
    for (const bob of [1, 2, 3]) {
      if (alice === bob) continue;
      const carol = 6 - alice - bob;
      for (const timing of ['before', 'after'] as const)
        for (const action of ['redo', 'undo second', 'undo both'] as const) {
          const name = `${action}, Z ${timing} undo, A=${alice}, B=${bob}, C=${carol}`;
          yield {
            name,
            alice,
            bob,
            carol,
            timing,
            action,
            requirement: action === 'redo' ? 'PB-07' : action === 'undo second' ? 'PB-08' : 'PB-09',
            kind: 'restoration' as const,
          };
        }
      for (const source of ['late', 'original', 'received'] as const) {
        for (const observation of observations) {
          const label = source === 'late' ? '' : source + ' ';
          const name = `${label}Carol ${observation.edit}, A=${alice}, B=${bob}, C=${carol}`;
          yield {
            name,
            alice,
            bob,
            carol,
            source,
            observation,
            requirement:
              source !== 'late'
                ? 'PB-26'
                : observation.edit === 'format' || observation.edit === 'delete'
                  ? 'PB-12'
                  : observation.edit === 'inside' || observation.edit === 'end'
                    ? 'PB-11'
                    : 'PB-10',
            kind: 'scope' as const,
          };
        }
      }
    }
}

export type HistoryCase = ReturnType<typeof histories> extends Generator<infer T> ? T : never;

export const restoredOrders = (keepEdit: boolean) =>
  keepEdit ? (['X!YZ', 'ZX!Y'] as const) : (['XYZ', 'ZXY'] as const);

interface Author {
  join(): void;
  type(row: number, offset: number, value: string): void;
  erase(row: number, offset: number): void;
  bold(row: number, offset: number): void;
  undo(): void;
  redo(): void;
}

export type HistoryObservation = {
  expectation?: (checkpoint: string, text: string[], bold: string) => void;
  recordOrder?: (text: string) => void;
};

export async function replayHistory<T extends Author>(
  scenario: HistoryCase,
  a: T,
  b: T,
  c: T,
  send: (from: T, to: T) => void,
  read: (readers: T[], checkpoint: string) => Promise<{ paragraphs: string[]; bold: string }>,
  order: 'client' | 'either',
  observation: HistoryObservation = {}
) {
  const check = async (checkpoint: string, readers: T[], expected: string[], bold = '') => {
    observation.expectation?.(checkpoint, expected, bold);
    const { paragraphs: actual, bold: actualBold } = await read(readers, checkpoint);
    if (bold === actualBold && isDeepStrictEqual(actual, expected)) return null;
    return {
      checkpoint,
      expected,
      actual,
      ...(bold || actualBold ? { format: { expected: bold, actual: actualBold } } : {}),
      readers: readers.map((r) => (r === a ? 'Alice' : r === b ? 'Bob' : 'Carol')),
    };
  };

  if (scenario.source !== 'original') a.type(1, 0, 'XY');
  if (scenario.source === 'received') send(a, b);
  if (scenario.source === 'original' || scenario.source === 'received') {
    const before = await check('before join', [a, b], ['A', 'XY']);
    if (before) return before;
  }
  if (scenario.kind === 'restoration') c.type(1, 0, 'Z');
  b.join();
  send(a, b);
  send(b, a);
  const joined = await check('join', [a, b], ['AXY']);
  if (joined) return joined;
  if (scenario.kind === 'scope') {
    // Carol receives the result before editing it. She owns neither the join nor XY.
    send(b, c);
    const received = await check('Carol receives', [a, b, c], ['AXY']);
    if (received) return received;
    const change = scenario.observation;
    const bold = change.edit === 'format' ? 'X' : undefined;
    if (change.edit === 'delete') c.erase(0, 2);
    else if (change.edit === 'format') c.bold(0, 1);
    else c.type(0, change.offset, 'q');
    send(c, b);
    send(c, a);
    const edited = await check('Carol edits', [a, b, c], [change.joined], bold);
    if (edited) return edited;
    b.undo();
    send(b, a);
    send(b, c);
    const restored = await check('join undo', [a, b, c], [...change.undone], bold);
    if (restored && !isDeepStrictEqual(restored.expected, restored.actual)) return restored;
    b.redo();
    send(b, a);
    send(b, c);
    // Formatting alone cannot invalidate the next text position. Check redo
    // even if undo lost the mark. A second failure must change the evidence.
    const redone = await check('join redo', [a, b, c], [change.joined], bold);
    return restored && redone ? { ...restored, redone } : (restored ?? redone);
  }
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
  const left = 'A';
  const choices = restoredOrders(keepEdit);
  let right = choices[scenario.carol < scenario.alice ? 1 : 0];
  const undone = await check('join undo', [a, b, c], [left, right]);
  if (undone) {
    const other = choices.find((order) => order !== right);
    if (
      order === 'client' ||
      undone.format ||
      !other ||
      undone.actual.length !== 2 ||
      undone.actual[0] !== left ||
      undone.actual[1] !== other
    )
      return undone;
    right = other;
  }
  observation.recordOrder?.(right);

  a.type(0, left.length, 'a');
  b.type(1, right.length, 'b');
  send(a, b);
  send(b, a);
  send(b, c);
  return check('edit both paragraphs', [a, b, c], [left + 'a', right + 'b']);
}
