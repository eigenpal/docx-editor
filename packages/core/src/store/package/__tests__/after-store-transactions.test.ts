// `afterStoreTransactions`: a store subscriber reads its commit after the outermost
// transaction, with the journal that it publishes, ends.
import { expect, test } from 'bun:test';
import {
  afterStoreTransactions,
  runObservedStoreTransaction,
} from '../canonical-primitive-capture.ts';

const store = {};
const transaction = (run: () => void) => runObservedStoreTransaction(store, run, () => true);

test('outside a transaction, the read and the delivery run at once', () => {
  const log: string[] = [];
  afterStoreTransactions(
    () => log.push('read'),
    () => log.push('deliver')
  );
  expect(log).toEqual(['read', 'deliver']);
});

test('reads wait for the outermost transaction, and all run before the first delivery', () => {
  const log: string[] = [];
  transaction(() => {
    afterStoreTransactions(
      () => log.push('read outer'),
      () => log.push('deliver outer')
    );
    transaction(() =>
      afterStoreTransactions(
        () => log.push('read nested'),
        () => log.push('deliver nested')
      )
    );
    log.push('end');
  });
  expect(log).toEqual(['end', 'read outer', 'read nested', 'deliver outer', 'deliver nested']);
});

test("a delivery's own transaction is read at once and delivered after the rest", () => {
  const log: string[] = [];
  transaction(() => {
    afterStoreTransactions(
      () => log.push('read A'),
      () => {
        log.push('deliver A');
        transaction(() =>
          afterStoreTransactions(
            () => log.push('read T'),
            () => log.push('deliver T')
          )
        );
      }
    );
    afterStoreTransactions(
      () => log.push('read B'),
      () => log.push('deliver B')
    );
  });
  expect(log).toEqual(['read A', 'read B', 'deliver A', 'read T', 'deliver B', 'deliver T']);
});

test('every callback runs, and the first error in run order reaches the caller', () => {
  const log: string[] = [];
  const readError = new Error('read');
  expect(() =>
    transaction(() => {
      afterStoreTransactions(
        () => log.push('read'),
        () => {
          throw new Error('delivery');
        }
      );
      afterStoreTransactions(
        () => {
          throw readError;
        },
        () => log.push('deliver')
      );
    })
  ).toThrow(readError);
  expect(log).toEqual(['read', 'deliver']);
});
