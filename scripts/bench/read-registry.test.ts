// `check:reads` runs this file, so a stale registry entry fails while you edit. Keep each test
// here fast. `check-reads-registry.test.ts` tests the check itself.
import { expect, test } from 'bun:test';
import { reads } from './read-registry.ts';
import { checkRegistry } from './read-registry-check.ts';

// The check loads every owner, which can exceed the default timeout on a slow machine.
test('registry read limits: each owner is an exported function and each test exists', async () => {
  expect(Object.keys(reads)).not.toBeEmpty();
  await checkRegistry(reads);
}, 30_000);
