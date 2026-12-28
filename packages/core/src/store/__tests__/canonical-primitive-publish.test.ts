// Immediate journal publication.
//
// A journal carries absolute positions against the tree its transaction committed against, so
// it must reach its listener before anything else can move that tree. Publication is therefore
// part of the commit, not a later task.

import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import {
  afterUnpublishedEdit,
  flushPendingCanonicalJournals,
  observeCanonicalPrimitiveJournal,
  storeHasPendingCanonicalJournals,
  storeHasUnpublishedEdit,
  type CanonicalPrimitiveJournal,
} from '../../collaboration/primitive-journal.ts';
import {
  afterStoreTransactions,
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
    // The nested commit continues the loop of the outer one in `publishStore`. Leaving its
    // journal in the FIFO would drop an edit with no error.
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

  describe('a commit in a listener is published', () => {
    const idOf = (journal: CanonicalPrimitiveJournal): string => {
      const effect = journal.effects[0];
      return effect?.kind === 'moveNode' ? effect.logicalId : 'other';
    };

    test('before it returns, and in order for each listener', () => {
      const host = {};
      const [first, second]: [string[], string[]] = [[], []];
      observeCanonicalPrimitiveJournal(host, (journal) => {
        first.push(idOf(journal));
        if (first.length > 1) return;
        commit(host, 'n2');
        expect(first).toEqual(['n1', 'n2']);
        expect(second).toEqual(['n1', 'n2']);
        commit(host, 'n3');
        expect(first).toEqual(['n1', 'n2', 'n3']);
        expect(storeHasUnpublishedEdit(host)).toBe(false);
      });
      observeCanonicalPrimitiveJournal(host, (journal) => second.push(idOf(journal)));
      commit(host, 'n1');
      expect(second).toEqual(['n1', 'n2', 'n3']);
    });

    test('and not to a listener that stopped', () => {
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

  test('an error of a listener does not keep the journal from the next listener', () => {
    const host = {};
    let seen = 0;
    observeCanonicalPrimitiveJournal(host, () => {
      throw new Error('listener');
    });
    observeCanonicalPrimitiveJournal(host, () => (seen += 1));
    expect(() => commit(host, 'n1')).toThrow('listener');
    expect(seen).toBe(1);
  });

  test('the end of an unpublished edit is told once, also without a journal', () => {
    const [host, other] = [{}, {}];
    for (const store of [host, other]) observeCanonicalPrimitiveJournal(store, () => {});
    const ends: string[] = [];
    afterUnpublishedEdit(host, () => ends.push('no edit'));
    const run = (name: string, ok: boolean): void => {
      runObservedStoreTransaction(
        host,
        () => {
          afterUnpublishedEdit(host, () => ends.push('before the edit'));
          recordMoveNode('n1', 'parent', 0);
          afterUnpublishedEdit(host, () => ends.push(name));
          afterUnpublishedEdit(other, () => ends.push('other store'));
          expect(ends).not.toContain(name);
          return { ok, change: true };
        },
        (result) => result.ok
      );
    };
    run('refused', false);
    expect(ends).toEqual(['refused']);
    run('published', true);
    expect(ends).toEqual(['refused', 'published']);
  });

  /** Two observed stores, and a transaction with one edit on either. */
  function twoStores() {
    const [host, other] = [{}, {}];
    for (const store of [host, other]) observeCanonicalPrimitiveJournal(store, () => {});
    const edit = (store: object, ok: boolean, after: () => void = () => {}): boolean =>
      runObservedStoreTransaction(
        store,
        () => {
          recordMoveNode('n1', 'parent', 0);
          after();
          return ok;
        },
        (result) => result
      );
    return { host, other, edit };
  }

  test('the end of an edit does not wait for a transaction of another store', () => {
    const { host, other, edit } = twoStores();
    const log: string[] = [];
    edit(other, true, () => {
      afterUnpublishedEdit(other, () => log.push('end of the other'));
      afterStoreTransactions(() => log.push('read of the other'));
      edit(host, false, () => afterUnpublishedEdit(host, () => log.push('end')));
      log.push('returned');
    });
    expect(log).toEqual(['end', 'returned', 'read of the other', 'end of the other']);
  });

  test('the end of an edit comes after its observers and reads, and before a delivery', () => {
    const { host, other, edit } = twoStores();
    const log: string[] = [];
    observeCanonicalPrimitiveJournal(host, () => {
      if (log.length > 0) return;
      log.push('first observer');
      edit(host, false);
      log.push('its edit ended');
    });
    observeCanonicalPrimitiveJournal(host, () => log.push('second observer'));
    const run = (): boolean =>
      edit(host, true, () => {
        afterUnpublishedEdit(host, () => {
          log.push('end');
          afterStoreTransactions(() => log.push('read of the end'));
        });
        afterUnpublishedEdit(host, () => log.push('second end'));
        afterStoreTransactions(
          () => log.push('read'),
          () => log.push('delivery')
        );
      });
    const expected = ['first observer', 'its edit ended', 'second observer', 'read', 'end'];
    expected.push('read of the end', 'second end');
    run();
    expect(log.splice(0)).toEqual([...expected, 'delivery']);
    edit(other, true, () => {
      run();
      log.push('returned');
    });
    expect(log).toEqual([...expected, 'returned', 'delivery']);
  });

  test('a listener that throws at the end of an edit leaves the result as it is', () => {
    const { host, other, edit } = twoStores();
    const uncaught: string[] = [];
    const microtasks = spyOn(globalThis, 'queueMicrotask').mockImplementation((task) => {
      try {
        task();
      } catch (error) {
        uncaught.push((error as Error).message);
      }
    });
    try {
      let ends = 0;
      const listen = (): void => {
        afterUnpublishedEdit(host, () => {
          throw new Error('listener');
        });
        afterUnpublishedEdit(host, () => (ends += 1));
      };
      expect(edit(host, false, listen)).toBe(false);
      expect(edit(host, true, listen)).toBe(true);
      expect(edit(other, true, () => edit(host, false, listen))).toBe(true);
      expect(() =>
        edit(host, true, () => {
          listen();
          throw new Error('edit');
        })
      ).toThrow('edit');
      expect(ends).toBe(4);
      expect(uncaught).toEqual(Array(4).fill('listener'));
    } finally {
      microtasks.mockRestore();
    }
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
