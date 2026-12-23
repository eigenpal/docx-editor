/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect } from 'bun:test';
import * as Y from 'yjs';

// Wait for the Undo manager. Flushing a pending edit can also deliver a transaction.
export function interruptUndo(
  doc: Y.Doc,
  step: () => unknown,
  at: number,
  event:
    | 'afterTransactionCleanup'
    | 'beforeObserverCalls'
    | 'afterTransaction'
    | 'beforeTransaction' = 'afterTransaction'
) {
  const error = new Error('interrupted history delivery');
  let started = false;
  let count = 0;
  const interrupt = (transaction: Y.Transaction) => {
    if (transaction.origin instanceof Y.UndoManager) started = true;
    if (started && ++count === at) throw error;
  };
  doc.on(event, interrupt);
  let caught: unknown;
  try {
    step();
  } catch (cause) {
    caught = cause;
  } finally {
    doc.off(event, interrupt);
  }
  expect(caught).toBe(error);
  expect(count).toBeGreaterThanOrEqual(at);
}
