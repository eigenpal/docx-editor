// A session can receive writes directly, without passing through the editor's
// command dispatcher. Let the active editor finish preceding keyboard input
// before any such write reads its target or starts a store transaction.
import type { TreeDocxSessionView } from './tree-session-contract.ts';

interface Order {
  readonly readers: Set<() => void>;
  asynchronous: number;
  shared: boolean;
}
const bySession = new WeakMap<object, Order>();

// A saved reference to a method must follow the same ordering as a fresh
// lookup. Install the checks when creating the session, before publishing it.
export function orderSessionInput(session: TreeDocxSessionView): void {
  const order: Order = { readers: new Set(), asynchronous: 0, shared: false };
  bySession.set(session, order);
  const finish = () => {
    for (const pending of order.readers) pending();
  };
  function wrap<T extends object>(target: T, key: keyof T) {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    if (!descriptor || typeof descriptor.value !== 'function') return;
    const run = descriptor.value as (...args: unknown[]) => unknown;
    descriptor.value = function (this: unknown, ...args: unknown[]) {
      finish();
      if (key === 'collaborationPort') order.shared = true;
      if (key !== 'insertImage' && key !== 'replaceImage') return run.apply(this, args);
      // An image may await a decoder before publishing its package.
      order.asynchronous++;
      const done = () => {
        order.asynchronous--;
      };
      try {
        return (run.apply(this, args) as Promise<unknown>).finally(done);
      } catch (error) {
        done();
        throw error;
      }
    };
    Object.defineProperty(target, key, descriptor);
  }
  for (const key of [
    'applyTreeOps',
    'applyTreeOpsAtomic',
    'undo',
    'redo',
    'beginComposition',
    'endComposition',
    'collaborationPort',
    'replyToComment',
    'setCommentResolved',
    'setCommentText',
    'setCommentTexts',
    'deleteComment',
    'deleteComments',
    'insertCustomNode',
    'removeCustomNode',
    'sweepCustomNodePayloads',
    'insertImage',
    'replaceImage',
    'deleteImage',
    'deleteImageTracked',
    'applyImageProperties',
    'applyDrawingFrameOps',
    'applyFragmentPaste',
    'replacePackage',
    'applyPackageUpdate',
    'save',
    'saveSteps',
  ] as const)
    wrap(session, key);
  const charts = session.charts;
  session.charts = () => {
    const lanes = charts();
    for (const key of ['insert', 'duplicate', 'edit'] as const) wrap(lanes, key);
    return lanes;
  };
  const objects = session.embeddedObjects;
  session.embeddedObjects = () => {
    const lanes = objects();
    wrap(lanes, 'replace');
    wrap(lanes, 'replacePictureTracked');
    return lanes;
  };
}

export function registerPendingInput(session: TreeDocxSessionView, flush: () => void) {
  const order = bySession.get(session);
  if (order) {
    for (const previous of order.readers) previous();
    order.readers.add(flush);
  }
  return {
    exclusive: () =>
      !!order &&
      order.readers.size === 1 &&
      order.readers.has(flush) &&
      !order.shared &&
      !order.asynchronous,
    dispose: () => order?.readers.delete(flush),
  };
}
