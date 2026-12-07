import { expect, spyOn, test } from 'bun:test';
import { createEditorEvents } from '../editor-events.ts';

for (const nested of [false, true]) {
  test(`deferred changes preserve emission order during listener edits (nested=${nested})`, () => {
    const events = createEditorEvents(() => {
      throw new Error('No snapshot requested');
    });
    const seen: string[] = [];
    events.on('change', ({ revision }) => {
      seen.push(`first:${revision}`);
      if (revision === 1) {
        const emit = () => events.emitDocumentChange({ revision: 3 });
        if (nested) events.defer(emit);
        else emit();
      }
    });
    events.on('change', ({ revision }) => seen.push(`second:${revision}`));
    events.defer(() => {
      events.emitDocumentChange({ revision: 1 });
      events.emitDocumentChange({ revision: 2 });
      expect(seen).toEqual([]);
    });
    expect(seen).toEqual(['first:1', 'second:1', 'first:2', 'second:2', 'first:3', 'second:3']);
    events.emitDocumentChange({ revision: 4 });
    expect(seen.slice(-2)).toEqual(['first:4', 'second:4']);
  });
}

test('a throwing deferred listener does not prevent queued listener edits from draining', () => {
  const events = createEditorEvents(() => {
    throw new Error('No snapshot requested');
  });
  const seen: number[] = [];
  events.on('change', ({ revision }) => {
    seen.push(revision);
    if (revision === 1) {
      events.emitDocumentChange({ revision: 3 });
      throw new Error('Host listener failed');
    }
  });
  expect(() =>
    events.defer(() => {
      events.emitDocumentChange({ revision: 1 });
      events.emitDocumentChange({ revision: 2 });
    })
  ).not.toThrow();
  expect(seen).toEqual([1, 2, 3]);
});

test('ordinary commit batches propagate the first listener error after draining', () => {
  const events = createEditorEvents(() => {
    throw new Error('No snapshot requested');
  });
  const seen: number[] = [];
  events.on('change', ({ revision }) => {
    seen.push(revision);
    if (revision === 1) {
      events.emitDocumentChange({ revision: 3 });
      throw new Error('first listener error');
    }
    if (revision === 2) throw new Error('second listener error');
  });
  expect(() =>
    events.defer(() => {
      events.emitDocumentChange({ revision: 1 });
      events.emitDocumentChange({ revision: 2 });
    }, true)
  ).toThrow('first listener error');
  expect(seen).toEqual([1, 2, 3]);
  events.emitDocumentChange({ revision: 4 });
  expect(seen).toEqual([1, 2, 3, 4]);
});

test('an outer preview batch keeps its listener error policy for nested ordinary commits', () => {
  const events = createEditorEvents(() => {
    throw new Error('No snapshot requested');
  });
  events.on('change', () => {
    throw new Error('listener error');
  });
  expect(() =>
    events.defer(() => {
      events.defer(() => events.emitDocumentChange({ revision: 1 }), true);
    })
  ).not.toThrow();
});

test('a callback failure takes precedence over its queued listener failure', () => {
  const events = createEditorEvents(() => {
    throw new Error('No snapshot requested');
  });
  events.on('change', () => {
    throw new Error('listener error');
  });
  expect(() =>
    events.defer(() => {
      events.emitDocumentChange({ revision: 1 });
      throw new Error('callback error');
    }, true)
  ).toThrow('callback error');
});

test('a read holds the notifications it queues until a microtask', async () => {
  const events = createEditorEvents(() => {
    throw new Error('No snapshot requested');
  });
  const seen: number[] = [];
  events.on('change', ({ revision }) => seen.push(revision));
  const value = events.afterRead(() => {
    events.emitDocumentChange({ revision: 1 });
    return 'read';
  });
  expect(value).toBe('read');
  expect(seen).toEqual([]);
  await Promise.resolve();
  expect(seen).toEqual([1]);
  // Nothing is held after the delivery.
  events.emitDocumentChange({ revision: 2 });
  expect(seen).toEqual([1, 2]);
});

test('a later event delivers the held notifications first, synchronously', () => {
  const events = createEditorEvents(() => {
    throw new Error('No snapshot requested');
  });
  const seen: string[] = [];
  events.on('change', ({ revision }) => seen.push(`change:${revision}`));
  events.on('error', () => seen.push('error'));
  events.afterRead(() => events.emitDocumentChange({ revision: 1 }));
  expect(seen).toEqual([]);
  // An event outside any commit, as a caret move, a zoom, or an error emits.
  events.emitError(new Error('later'));
  expect(seen).toEqual(['change:1', 'error']);
});

test('a commit after a read delivers the held notifications first, synchronously', () => {
  const events = createEditorEvents(() => {
    throw new Error('No snapshot requested');
  });
  const seen: number[] = [];
  events.on('change', ({ revision }) => seen.push(revision));
  events.afterRead(() => events.emitDocumentChange({ revision: 1 }));
  events.defer(() => events.emitDocumentChange({ revision: 2 }));
  expect(seen).toEqual([1, 2]);
  // That commit delivered the held notification, so later events stay synchronous.
  events.emitDocumentChange({ revision: 3 });
  expect(seen).toEqual([1, 2, 3]);
});

test('a read inside a commit leaves delivery to the commit', () => {
  const events = createEditorEvents(() => {
    throw new Error('No snapshot requested');
  });
  const seen: number[] = [];
  events.on('change', ({ revision }) => seen.push(revision));
  events.defer(() => {
    events.afterRead(() => events.emitDocumentChange({ revision: 1 }));
    expect(seen).toEqual([]);
  });
  expect(seen).toEqual([1]);
});

test('a read that queues nothing changes no delivery', () => {
  const events = createEditorEvents(() => {
    throw new Error('No snapshot requested');
  });
  const seen: number[] = [];
  events.on('change', ({ revision }) => seen.push(revision));
  events.afterRead(() => 0);
  events.emitDocumentChange({ revision: 1 });
  expect(seen).toEqual([1]);
});

test('a held listener error reports as uncaught and never throws from a later commit', async () => {
  const events = createEditorEvents(() => {
    throw new Error('No snapshot requested');
  });
  const seen: number[] = [];
  events.on('change', ({ revision }) => {
    seen.push(revision);
    if (revision === 1) throw new Error('read listener failed');
  });
  const uncaught: unknown[] = [];
  const original = globalThis.queueMicrotask;
  globalThis.queueMicrotask = (task) =>
    original(() => {
      try {
        task();
      } catch (error) {
        uncaught.push(error);
      }
    });
  try {
    events.afterRead(() => events.emitDocumentChange({ revision: 1 }));
    // The commit delivers the held notification first. Its error is not the commit's.
    expect(() =>
      events.defer(() => events.emitDocumentChange({ revision: 2 }), true)
    ).not.toThrow();
    expect(seen).toEqual([1, 2]);
    await Promise.resolve();
    await Promise.resolve();
    expect(uncaught.map((error) => (error as Error).message)).toEqual(['read listener failed']);
  } finally {
    globalThis.queueMicrotask = original;
  }
});

test('clear drops held notifications', async () => {
  const events = createEditorEvents(() => {
    throw new Error('No snapshot requested');
  });
  const seen: number[] = [];
  events.on('change', ({ revision }) => seen.push(revision));
  events.afterRead(() => events.emitDocumentChange({ revision: 1 }));
  events.clear();
  events.on('change', ({ revision }) => seen.push(revision));
  events.emitDocumentChange({ revision: 2 });
  expect(seen).toEqual([2]);
  await Promise.resolve();
  expect(seen).toEqual([2]);
});

test("another editor's commit inside a read waits for the read too", async () => {
  const reading = createEditorEvents(() => {
    throw new Error('No snapshot requested');
  });
  const other = createEditorEvents(() => {
    throw new Error('No snapshot requested');
  });
  const seen: string[] = [];
  other.on('change', ({ revision }) => seen.push(`other:${revision}`));
  reading.afterRead(() => {
    // A store both editors share notifies the other editor inside this read.
    other.defer(() => other.emitDocumentChange({ revision: 1 }), true);
    other.emitDocumentChange({ revision: 2 });
    expect(seen).toEqual([]);
  });
  expect(seen).toEqual([]);
  await Promise.resolve();
  expect(seen).toEqual(['other:1', 'other:2']);
  other.emitDocumentChange({ revision: 3 });
  expect(seen).toEqual(['other:1', 'other:2', 'other:3']);
});

test('a remote notification keeps its error policy when a local edit drains it', () => {
  const events = createEditorEvents(() => {
    throw new Error('unexpected snapshot');
  });
  const receiverError = new Error('receiver listener');
  const localError = new Error('local listener');
  events.on('change', ({ revision }) => {
    throw revision === 1 ? receiverError : localError;
  });
  const reports: Array<() => void> = [];
  const microtasks = spyOn(globalThis, 'queueMicrotask').mockImplementation((callback) => {
    reports.push(callback);
  });
  try {
    expect(() =>
      events.defer(() => {
        events.defer(() => events.emitDocumentChange({ revision: 1 }), 'remote');
        events.emitDocumentChange({ revision: 2 });
      }, true)
    ).toThrow(localError);
    expect(reports).toHaveLength(1);
    expect(reports[0]!).toThrow(receiverError);
    // An actual apply failure still reaches the remote caller.
    const applyError = new Error('invalid package');
    expect(() =>
      events.defer(() => {
        throw applyError;
      }, 'remote')
    ).toThrow(applyError);
    expect(reports).toHaveLength(1);
  } finally {
    microtasks.mockRestore();
  }
});
