// The split tracker (split-cut-tracker.ts) runs in every transaction of an observed store. Until a
// transaction splits a paragraph (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22), it keeps the edited
// paragraphs' old nodes and reads no text: typing in a long paragraph costs what it costs with
// no observer.
import { expect, test } from 'bun:test';
import {
  flushPendingCanonicalJournals,
  observeCanonicalPrimitiveJournal,
} from '../../collaboration/primitive-journal.ts';
import { splitCutCharactersReadBy } from '../store/split-cut-tracker.ts';
import {
  openStore,
  paragraphIds,
  plainDoc,
} from './canonical-primitive-journal-coverage-support.ts';

const BODY = { kind: 'body' } as const;
const LONG = 1_000_000;
// A paragraph of a million characters, then a short one.
const body =
  `<w:p><w:r><w:t>${'a'.repeat(LONG)}</w:t></w:r></w:p>` +
  '<w:p><w:r><w:t>World</w:t></w:r></w:p><w:sectPr/>';

/** The characters the trackers read while `edit` runs on a fresh, observed store. */
function charactersReadBy(edit: (store: ReturnType<typeof openStore>, id: string) => void) {
  const store = openStore(plainDoc(body));
  const [id] = paragraphIds(store);
  const stop = observeCanonicalPrimitiveJournal(store, () => {});
  try {
    return splitCutCharactersReadBy(() => {
      edit(store, id!);
      flushPendingCanonicalJournals(store);
    });
  } finally {
    stop();
  }
}

test('a transaction without a split reads no text', () => {
  const read = charactersReadBy((store, id) => {
    for (let key = 0; key < 200; key += 1) {
      const result = store.transact(BODY, (ctx) => {
        ctx.apply({ op: 'insertText', paragraphId: id, offset: 10 + key, text: 'q' });
        ctx.apply({ op: 'deleteText', paragraphId: id, start: 5, end: 6 });
      });
      expect(result.ok).toBe(true);
    }
  });
  expect(read).toBe(0);
});

test('a split reads each paragraph it follows about once', () => {
  const read = charactersReadBy((store, id) => {
    const result = store.transact(BODY, (ctx) => {
      ctx.apply({ op: 'insertText', paragraphId: id, offset: 3, text: 'One.Two.' });
      ctx.apply({ op: 'splitParagraphMany', paragraphId: id, offsets: [7] });
    });
    expect(result.ok).toBe(true);
  });
  expect(read).toBeGreaterThan(0);
  expect(read).toBeLessThanOrEqual(3 * (LONG + 10));
});
