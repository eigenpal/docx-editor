// The type buffer lands typed text only after a peer's commit has carried the caret (#2673).
import { expect, test } from 'bun:test';
import { createTypeBuffer, type TypeBufferDeps } from '../surface-type-buffer.ts';

function harness(overrides: Partial<TypeBufferDeps> = {}) {
  const log: string[] = [];
  const tasks = new Map<number, () => void>();
  let next = 0;
  const state = { remote: false, reading: false };
  const buffer = createTypeBuffer({
    timers: {
      setTimeout: (run: () => void) => {
        next += 1;
        tasks.set(next, run);
        return next;
      },
      clearTimeout: (id: number) => void tasks.delete(id),
    } as unknown as TypeBufferDeps['timers'],
    task: (run) => run,
    landing: { active: () => false, wrap: (task) => task },
    landComposed: () => {},
    remoteCarryPending: () => state.remote,
    inPublishedRead: () => state.reading,
    flushLayout: () => {
      log.push('layout');
      state.remote = false;
    },
    land: (text) => log.push(`land ${text}`),
    ...overrides,
  });
  const runTasks = () => {
    for (const [id, run] of [...tasks]) {
      tasks.delete(id);
      run();
    }
  };
  return { buffer, log, state, tasks, runTasks };
}

test('a flush runs the pending pass of a peer commit before the text lands', () => {
  const { buffer, log, state } = harness();
  buffer.enqueue('ab');
  state.remote = true;
  buffer.flush();
  expect(log).toEqual(['layout', 'land ab']);
  expect(buffer.pending()).toBe(false);
});

test('a published read keeps the text buffered while a peer commit waits', () => {
  const { buffer, log, state, tasks, runTasks } = harness();
  buffer.enqueue('ab');
  state.remote = true;
  state.reading = true;
  buffer.flush();
  expect(log).toEqual([]);
  expect(buffer.pending()).toBe(true);
  expect(tasks.size).toBe(1);
  state.reading = false;
  runTasks();
  expect(log).toEqual(['layout', 'land ab']);
});

test('a published read with no peer commit waiting lands the text', () => {
  const { buffer, log, state } = harness();
  buffer.enqueue('ab');
  state.reading = true;
  buffer.flush();
  expect(log).toEqual(['land ab']);
});

test('a flush inside the carrying pass does not land the text early', () => {
  let nested: (() => void) | null = null;
  const { buffer, log, state } = harness({
    flushLayout: () => {
      log.push('layout');
      state.remote = false;
      nested?.();
    },
  });
  nested = () => buffer.flush();
  buffer.enqueue('ab');
  state.remote = true;
  buffer.flush();
  expect(log).toEqual(['layout', 'land ab']);
});

test('a host move during layout lands keys only after the remote caret maps', () => {
  const { buffer, log, state } = harness({
    flushLayout: () => {
      buffer.flush('selectionMove');
      expect(log).toEqual([]);
      state.remote = false;
      buffer.flush('selectionMove');
      expect(log).toEqual(['land ab']);
      log.push('host move');
    },
  });
  buffer.enqueue('ab');
  state.remote = true;
  buffer.flush();
  expect(log).toEqual(['land ab', 'host move']);
});

test('a throwing land keeps the text, ahead of text typed during it', () => {
  let fail = true;
  let typeDuring: (() => void) | null = null;
  const { buffer, log } = harness({
    land: (text) => {
      typeDuring?.();
      if (fail) throw new Error('refused');
      log.push(`land ${text}`);
    },
  });
  typeDuring = () => buffer.enqueue('c');
  buffer.enqueue('ab');
  expect(() => buffer.flush()).toThrow('refused');
  fail = false;
  typeDuring = null;
  buffer.flush();
  expect(log).toEqual(['land abc']);
});

test('an empty buffer runs no pass, and a pass that leaves the carry waiting lands once', () => {
  const { buffer, log, state } = harness({ flushLayout: () => void log.push('layout') });
  state.remote = true;
  buffer.flush();
  expect(log).toEqual([]);
  buffer.enqueue('ab');
  buffer.flush();
  buffer.flush();
  expect(log).toEqual(['layout', 'land ab']);
});

test('the carrying pass is not typing, and a pass that throws keeps the text', () => {
  let flushingDuringPass: boolean | null = null;
  let fail = true;
  const { buffer, log, state } = harness({
    flushLayout: () => {
      flushingDuringPass = buffer.flushing();
      if (fail) throw new Error('pass failed');
      state.remote = false;
    },
  });
  buffer.enqueue('ab');
  state.remote = true;
  expect(() => buffer.flush()).toThrow('pass failed');
  expect(flushingDuringPass).toBe(false);
  expect(log).toEqual([]);
  expect(buffer.pending()).toBe(true);
  fail = false;
  buffer.flush();
  expect(log).toEqual(['land ab']);
});
