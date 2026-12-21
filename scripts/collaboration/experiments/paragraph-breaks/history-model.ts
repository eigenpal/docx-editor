// Run the three-writer histories on the same retained sequence as the pair tests.
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { replayHistory, type HistoryCase } from './history.ts';
import { seed, Writer } from './sequence.ts';

class Author extends Writer {
  join() {
    this.apply(['join', 1]);
  }
  type(row: number, offset: number, value: string) {
    this.apply(['type', row, offset, value]);
  }
  erase(row: number, offset: number) {
    this.apply(['erase', row, offset]);
  }
}

export async function checkRetainedHistory(
  scenario: HistoryCase,
  recordOrder?: (text: string) => void
) {
  const bytes = seed(['A', scenario.source === 'original' ? 'XY' : '']);
  const a = new Author(scenario.alice, bytes, 'retain');
  const b = new Author(scenario.bob, bytes, 'retain');
  const c = new Author(scenario.carol, bytes, 'retain');
  try {
    return await replayHistory(
      scenario,
      a,
      b,
      c,
      (from, to) => Y.applyUpdate(to.doc, Y.encodeStateAsUpdate(from.doc), 'relay'),
      async (readers) => {
        const first = readers[0]!;
        const fresh = new Author(9, Y.encodeStateAsUpdate(first.doc), 'retain');
        try {
          const paragraphs = first.paragraphs();
          const bold = first.boldText();
          for (const reader of [...readers.slice(1), fresh]) {
            assert.deepEqual(reader.paragraphs(), paragraphs);
            assert.equal(reader.boldText(), bold);
          }
          return { paragraphs, bold };
        } finally {
          fresh.close();
        }
      },
      'either',
      { recordOrder }
    );
  } finally {
    a.close();
    b.close();
    c.close();
  }
}
