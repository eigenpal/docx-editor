// The split tracker (split-cut-tracker.ts) runs in every transaction of an observed store. Until a
// transaction splits a paragraph (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22), it keeps the edited
// paragraphs' old nodes and reads no text: typing in a long paragraph costs what it costs with
// no observer. Its own file, because it replaces the paragraph text read and counts the
// characters each read returns; it puts the real module back when the file ends, so a run of
// every file in one process reads text as before.
import { afterAll, expect, mock, test } from 'bun:test';
import * as modelText from '../store/paragraph-model-text.ts';

const realModule = { ...modelText };
const realText = modelText.paragraphModelTextOf;
let charactersRead = 0;
void mock.module('../store/paragraph-model-text.ts', () => ({
  ...modelText,
  paragraphModelTextOf: (paragraph: Parameters<typeof realText>[0]) => {
    const text = realText(paragraph);
    charactersRead += text.length;
    return text;
  },
}));
afterAll(() => {
  void mock.module('../store/paragraph-model-text.ts', () => realModule);
});

const { flushPendingCanonicalJournals, observeCanonicalPrimitiveJournal } =
  await import('../../collaboration/primitive-journal.ts');
const { openStore, paragraphIds, plainDoc } =
  await import('./canonical-primitive-journal-coverage-support.ts');

const BODY = { kind: 'body' } as const;
const LONG = 1_000_000;
// A paragraph of a million characters, then a short one.
const body =
  `<w:p><w:r><w:t>${'a'.repeat(LONG)}</w:t></w:r></w:p>` +
  '<w:p><w:r><w:t>World</w:t></w:r></w:p><w:sectPr/>';

/** The characters `edit` reads in a fresh store, with or without a journal observer. */
function charactersReadBy(
  observed: boolean,
  edit: (store: ReturnType<typeof openStore>, id: string) => void
): number {
  const store = openStore(plainDoc(body));
  const [id] = paragraphIds(store);
  const stop = observed ? observeCanonicalPrimitiveJournal(store, () => {}) : () => {};
  charactersRead = 0;
  edit(store, id!);
  flushPendingCanonicalJournals(store);
  const read = charactersRead;
  stop();
  return read;
}

const typing = (store: ReturnType<typeof openStore>, id: string) => {
  for (let key = 0; key < 200; key += 1) {
    const result = store.transact(BODY, (ctx) => {
      ctx.apply({ op: 'insertText', paragraphId: id, offset: 10 + key, text: 'q' });
      ctx.apply({ op: 'deleteText', paragraphId: id, start: 5, end: 6 });
    });
    expect(result.ok).toBe(true);
  }
};

test('a transaction without a split reads no more text when the store is observed', () => {
  expect(charactersReadBy(true, typing)).toBe(charactersReadBy(false, typing));
});

test('a split reads each paragraph it follows about once', () => {
  const splitting = (store: ReturnType<typeof openStore>, id: string) => {
    const result = store.transact(BODY, (ctx) => {
      ctx.apply({ op: 'insertText', paragraphId: id, offset: 3, text: 'One.Two.' });
      ctx.apply({ op: 'splitParagraphMany', paragraphId: id, offsets: [7] });
    });
    expect(result.ok).toBe(true);
  };
  const tracked = charactersReadBy(true, splitting) - charactersReadBy(false, splitting);
  expect(tracked).toBeGreaterThan(0);
  expect(tracked).toBeLessThanOrEqual(3 * (LONG + 10));
});
