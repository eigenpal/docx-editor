// Immediate journal publication.
//
// A journal carries absolute positions against the tree its transaction committed against, so
// it must reach its listener before anything else can move that tree. Publication is therefore
// part of the commit, not a later task.

import { afterEach, describe, expect, test } from 'bun:test';
import {
  flushPendingCanonicalJournals,
  observeCanonicalPrimitiveJournal,
  storeHasPendingCanonicalJournals,
  storeHasUnpublishedEdit,
  type CanonicalPrimitiveJournal,
} from '../../collaboration/primitive-journal.ts';
import {
  packageTransactionPublished,
  recordMoveNode,
  runObservedStoreTransaction,
} from '../package/canonical-primitive-capture.ts';

afterEach(() => {
  flushPendingCanonicalJournals();
});

function commit(host: object, id: string): void {
  runObservedStoreTransaction(
    host,
    () => {
      recordMoveNode(id, 'parent', 0);
      return { ok: true, change: true };
    },
    packageTransactionPublished
  );
}

describe('canonical primitive journal publication', () => {
  test('a committed transaction publishes before it returns', () => {
    const host = {};
    const journals: unknown[] = [];
    observeCanonicalPrimitiveJournal(host, (journal) => journals.push(journal));
    commit(host, 'n1');
    expect(journals).toHaveLength(1);
    expect(storeHasPendingCanonicalJournals(host)).toBe(false);
  });

  test('without observers a committed transaction publishes nothing', () => {
    const host = {};
    runObservedStoreTransaction(
      host,
      () => {
        recordMoveNode('n1', 'parent', 0);
        return { ok: true, change: true };
      },
      packageTransactionPublished
    );
    expect(storeHasPendingCanonicalJournals(host)).toBe(false);
  });

  test('two journals reach one listener in the order they committed', () => {
    const host = {};
    const seen: string[] = [];
    observeCanonicalPrimitiveJournal(host, (journal) => {
      const effect = journal.effects[0];
      seen.push(effect?.kind === 'moveNode' ? effect.logicalId : 'other');
    });
    commit(host, 'first');
    commit(host, 'second');
    expect(seen).toEqual(['first', 'second']);
  });

  test('a listener that edits the store it is publishing keeps its own journal', () => {
    // The nested commit cannot publish from inside the outer notify, so it waits in the FIFO.
    // Stranding it there would drop an edit with no error, which is what the drain loop in
    // `publishStore` exists to prevent.
    const host = {};
    const seen: string[] = [];
    let nested = false;
    observeCanonicalPrimitiveJournal(host, (journal) => {
      const effect = journal.effects[0];
      seen.push(effect?.kind === 'moveNode' ? effect.logicalId : 'other');
      if (nested) return;
      nested = true;
      commit(host, 'from-listener');
    });
    commit(host, 'outer');
    expect(seen).toEqual(['outer', 'from-listener']);
    expect(storeHasPendingCanonicalJournals(host)).toBe(false);
  });

  test('a listener sees whether journals after its own still wait', () => {
    const host = {};
    const waiting: boolean[] = [];
    let nested = false;
    observeCanonicalPrimitiveJournal(host, () => {
      waiting.push(storeHasUnpublishedEdit(host));
      if (nested) return;
      nested = true;
      commit(host, 'second');
      commit(host, 'third');
      waiting.push(storeHasUnpublishedEdit(host));
    });
    commit(host, 'first');
    expect(waiting).toEqual([false, true, true, false]);
  });

  describe('a listener that flushes gets the journals of its own edits', () => {
    const idOf = (journal: CanonicalPrimitiveJournal): string => {
      const effect = journal.effects[0];
      return effect?.kind === 'moveNode' ? effect.logicalId : 'other';
    };

    test('before the flush returns, and in order for each listener', () => {
      const host = {};
      const [first, second]: [string[], string[]] = [[], []];
      observeCanonicalPrimitiveJournal(host, (journal) => {
        first.push(idOf(journal));
        if (first.length > 1) return;
        commit(host, 'n2');
        commit(host, 'n3');
        expect(first).toEqual(['n1']);
        flushPendingCanonicalJournals(host);
        expect(first).toEqual(['n1', 'n2', 'n3']);
        expect(storeHasPendingCanonicalJournals(host)).toBe(false);
      });
      observeCanonicalPrimitiveJournal(host, (journal) => second.push(idOf(journal)));
      commit(host, 'n1');
      expect(second).toEqual(['n1', 'n2', 'n3']);
    });

    test('and a commit after the flush waits again', () => {
      const host = {};
      const seen: string[] = [];
      observeCanonicalPrimitiveJournal(host, (journal) => {
        seen.push(idOf(journal));
        if (seen.length > 1) return;
        commit(host, 'n2');
        flushPendingCanonicalJournals(host);
        commit(host, 'n3');
        expect(seen).toEqual(['n1', 'n2']);
      });
      commit(host, 'n1');
      expect(seen).toEqual(['n1', 'n2', 'n3']);
    });

    test('and one that stopped listening gets nothing', () => {
      const host = {};
      const seen: string[] = [];
      let stop = (): void => {};
      observeCanonicalPrimitiveJournal(host, () => stop());
      stop = observeCanonicalPrimitiveJournal(host, (journal) => seen.push(idOf(journal)));
      commit(host, 'n1');
      expect(seen).toEqual([]);
    });
  });

  test('an error of a listener leaves after every listener has every journal', () => {
    const host = {};
    const seen: string[] = [];
    observeCanonicalPrimitiveJournal(host, () => {
      seen.push('first');
      if (seen.length > 1) return;
      commit(host, 'n2');
      throw new Error('listener');
    });
    observeCanonicalPrimitiveJournal(host, () => seen.push('second'));
    expect(() => commit(host, 'n1')).toThrow('listener');
    expect(seen).toEqual(['first', 'second', 'first', 'second']);
    expect(storeHasPendingCanonicalJournals(host)).toBe(false);
    commit(host, 'n3');
    expect(seen).toHaveLength(6);
  });

  test('an edit is unpublished while its transaction runs, for its own store only', () => {
    const [host, other] = [{}, {}];
    for (const store of [host, other]) observeCanonicalPrimitiveJournal(store, () => {});
    const during: boolean[] = [];
    runObservedStoreTransaction(
      host,
      () => {
        during.push(storeHasUnpublishedEdit(host));
        recordMoveNode('n1', 'parent', 0);
        during.push(storeHasUnpublishedEdit(host), storeHasUnpublishedEdit(other));
        return { ok: false };
      },
      packageTransactionPublished
    );
    expect(during).toEqual([false, true, false]);
    expect(storeHasUnpublishedEdit(host)).toBe(false);
  });
});
