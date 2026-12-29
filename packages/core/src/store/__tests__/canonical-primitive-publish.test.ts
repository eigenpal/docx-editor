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

  test('nested commits finish delivery before the outer listener resumes', () => {
    const host = {};
    const other = {};
    const pending: [string, boolean][] = [];
    observeCanonicalPrimitiveJournal(host, (journal) => {
      const effect = journal.effects[0];
      if (effect?.kind === 'moveNode' && effect.logicalId === 'first') {
        commit(host, 'second');
        commit(host, 'third');
      }
      pending.push([
        effect?.kind === 'moveNode' ? effect.logicalId : 'other',
        storeHasPendingCanonicalJournals(host),
      ]);
      expect(storeHasPendingCanonicalJournals(other)).toBe(false);
    });
    commit(host, 'first');
    expect(pending).toEqual([
      ['second', false],
      ['third', false],
      ['first', false],
    ]);
    expect(storeHasPendingCanonicalJournals(host)).toBe(false);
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

  test('the end of an edit comes after its observers, reads, and deliveries', () => {
    const { host, other, edit } = twoStores();
    const log: string[] = [];
    observeCanonicalPrimitiveJournal(host, () => log.push('observer'));
    const run = (): void => {
      edit(host, true, () => {
        afterUnpublishedEdit(host, () => log.push('end'));
        afterStoreTransactions(
          () => log.push('read'),
          () => log.push('delivery')
        );
      });
      log.push('returned');
    };
    run();
    expect(log.splice(0)).toEqual(['observer', 'read', 'delivery', 'end', 'returned']);
    // A delivery always waits for the outermost transaction.
    edit(other, true, run);
    expect(log).toEqual(['observer', 'read', 'end', 'returned', 'delivery']);
  });

  test('an edit at the end of another one is complete when its call returns', () => {
    const { host, edit } = twoStores();
    const log: string[] = [];
    const editAtEnd = (name: string): void => {
      try {
        edit(host, true, () =>
          afterStoreTransactions(
            () => log.push(`read ${name}`),
            () => {
              throw new Error(`delivery ${name}`);
            }
          )
        );
      } catch (error) {
        log.push((error as Error).message);
      }
    };
    const refused = edit(host, false, () =>
      afterUnpublishedEdit(host, () => ['A', 'B'].forEach(editAtEnd))
    );
    expect(refused).toBe(false);
    expect(log).toEqual(['read A', 'delivery A', 'read B', 'delivery B']);
  });

  test('an edit of an observer ends before its call returns, after the other observers', () => {
    const { host, edit } = twoStores();
    const log: string[] = [];
    const observe = (name: string): void => {
      observeCanonicalPrimitiveJournal(host, () => {
        log.push(name);
        edit(host, false, () => afterUnpublishedEdit(host, () => log.push(`end in ${name}`)));
        log.push(`${name} returned`);
      });
    };
    observe('first');
    observe('last');
    edit(host, true, () => {
      afterUnpublishedEdit(host, () => log.push('end'));
      afterStoreTransactions(() => log.push('read'));
    });
    // The last observer gets the journal before anything can move the tree that it describes.
    const last = ['last', 'end in last', 'last returned'];
    expect(log).toEqual(['first', ...last, 'end in first', 'first returned', 'read', 'end']);
  });

  test('an edit of an observer that nothing waits for keeps the order of the observers', () => {
    const { host, edit } = twoStores();
    const log: string[] = [];
    observeCanonicalPrimitiveJournal(host, () => {
      edit(host, false);
      log.push('first returned');
    });
    observeCanonicalPrimitiveJournal(host, () => log.push('last'));
    edit(host, true);
    expect(log).toEqual(['first returned', 'last']);
  });

  test('an edit of an observer does not throw the error of an earlier observer', () => {
    const { host, edit } = twoStores();
    const returned: boolean[] = [];
    let journals = 0;
    observeCanonicalPrimitiveJournal(host, () => {
      journals += 1;
      if (journals === 1) throw new Error('first observer');
    });
    observeCanonicalPrimitiveJournal(host, () => {
      if (returned.length === 0 && journals === 1) returned.push(edit(host, true));
    });
    expect(() => edit(host, true)).toThrow('first observer');
    expect([journals, returned]).toEqual([2, [true]]);
  });

  test('an error of an observer leaves with its edit, not with an edit of another observer', () => {
    const { host, edit } = twoStores();
    const log: string[] = [];
    observeCanonicalPrimitiveJournal(host, () => {
      const refused = edit(host, false, () => afterUnpublishedEdit(host, () => log.push('end')));
      log.push(`returned ${refused}`);
    });
    observeCanonicalPrimitiveJournal(host, () => {
      log.push('last');
      throw new Error('last observer');
    });
    expect(() => edit(host, true)).toThrow('last observer');
    expect(log).toEqual(['last', 'end', 'returned false']);
  });

  test('a commit of an observer throws the error that its own journal gave', () => {
    const { host, edit } = twoStores();
    const log: string[] = [];
    const seen = { first: 0, editing: 0, last: 0 };
    observeCanonicalPrimitiveJournal(host, () => {
      seen.first += 1;
      if (seen.first === 1) throw new Error('first journal');
    });
    observeCanonicalPrimitiveJournal(host, () => {
      seen.editing += 1;
      // The refused edit delivers the second journal to the last observer.
      if (seen.editing === 2) edit(host, false, () => afterUnpublishedEdit(host, () => {}));
      if (seen.editing > 1) return;
      try {
        edit(host, true);
        log.push('returned');
      } catch (error) {
        log.push((error as Error).message);
      }
    });
    observeCanonicalPrimitiveJournal(host, () => {
      seen.last += 1;
      if (seen.last === 2) throw new Error('second journal');
    });
    expect(() => edit(host, true)).toThrow('first journal');
    expect(log).toEqual(['second journal']);
    expect(seen).toEqual({ first: 2, editing: 2, last: 2 });
  });

  test('the end of an edit waits for the transaction that holds the edit', () => {
    const { host, edit } = twoStores();
    const log: string[] = [];
    edit(host, true, () => {
      const empty = (): void => afterUnpublishedEdit(host, () => log.push('end'));
      runObservedStoreTransaction(host, empty, () => false);
      log.push('the empty transaction returned');
    });
    expect(log).toEqual(['the empty transaction returned', 'end']);
  });

  test('the end of an edit waits for a journal that comes after the running one', () => {
    const { host, edit } = twoStores();
    const log: string[] = [];
    let journals = 0;
    observeCanonicalPrimitiveJournal(host, () => {
      journals += 1;
      if (journals === 1) edit(host, true);
    });
    observeCanonicalPrimitiveJournal(host, () => {
      log.push('last observer');
      if (log.length > 1) return;
      // The journal of the other observer's edit is still to come.
      afterUnpublishedEdit(host, () => log.push('end'));
      edit(host, false, () => afterUnpublishedEdit(host, () => log.push('refused')));
    });
    edit(host, true);
    expect(log).toEqual(['last observer', 'last observer', 'refused', 'end']);
  });

  test('the end of an edit leaves the reads of another store for later', () => {
    const { host, other, edit } = twoStores();
    const log: string[] = [];
    edit(other, true, () => {
      edit(other, true, () => afterStoreTransactions(() => log.push('read of the other')));
      edit(host, false, () => afterUnpublishedEdit(host, () => log.push('end')));
    });
    expect(log).toEqual(['end', 'read of the other']);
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
      expect(uncaught.splice(0)).toEqual(Array(4).fill('listener'));
      const read = (): void => {
        afterUnpublishedEdit(host, () => {});
        afterStoreTransactions(() => {
          throw new Error('read');
        });
      };
      expect(edit(other, true, () => expect(edit(host, true, read)).toBe(true))).toBe(true);
      expect(uncaught).toEqual(['read']);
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
