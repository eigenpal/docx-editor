// Toolbar warnings follow the build flag, then NODE_ENV when the flag is absent.

import { afterEach, expect, mock, test } from 'bun:test';
import { developmentFrom, isDevelopment } from '../src/lib/is-development';
import { toolbarDevWarning } from '../src/editor/toolbar/toolbar-warnings';

const savedProcess = globalThis.process;
const savedEnv = process.env.NODE_ENV;
// Bun 1.5 supplies import.meta.env.DEV in tests. An empty DEV sets it to false.
const savedDev = process.env.DEV;
const savedWarn = console.warn;

function restoreProcess(): void {
  Object.defineProperty(globalThis, 'process', {
    value: savedProcess,
    configurable: true,
    writable: true,
  });
}

afterEach(() => {
  restoreProcess();
  process.env.NODE_ENV = savedEnv;
  if (savedDev === undefined) delete process.env.DEV;
  else process.env.DEV = savedDev;
  console.warn = savedWarn;
});

function withoutProcess<T>(run: () => T): T {
  delete (globalThis as { process?: unknown }).process;
  try {
    return run();
  } finally {
    restoreProcess();
  }
}

test('a production page without a process global prints nothing', () => {
  process.env.DEV = '';
  const warn = mock(() => {});
  console.warn = warn;
  expect(withoutProcess(() => isDevelopment())).toBe(false);
  withoutProcess(() => toolbarDevWarning('no process global'));
  expect(warn).not.toHaveBeenCalled();
});

test('a production build prints nothing and a development build prints once', () => {
  const warn = mock(() => {});
  console.warn = warn;
  process.env.DEV = '';
  process.env.NODE_ENV = 'production';
  expect(isDevelopment()).toBe(false);
  toolbarDevWarning('production build');
  expect(warn).not.toHaveBeenCalled();
  process.env.DEV = '1';
  process.env.NODE_ENV = 'development';
  expect(isDevelopment()).toBe(true);
  toolbarDevWarning('development build');
  toolbarDevWarning('development build');
  expect(warn).toHaveBeenCalledTimes(1);
});

test('a Vite build answers through import.meta.env.DEV, in development and in production', () => {
  // Vite leaves no `process` in the browser; its flag decides either way.
  expect(developmentFrom({ viteEnv: { DEV: true }, nodeEnv: undefined, hasProcess: false })).toBe(
    true
  );
  expect(developmentFrom({ viteEnv: { DEV: false }, nodeEnv: undefined, hasProcess: false })).toBe(
    false
  );
  // A production Vite build stays silent even where a `process` shim says development.
  expect(
    developmentFrom({ viteEnv: { DEV: false }, nodeEnv: 'development', hasProcess: true })
  ).toBe(false);
});

test('without a Vite flag the Node convention decides', () => {
  expect(developmentFrom({ viteEnv: undefined, nodeEnv: 'development', hasProcess: true })).toBe(
    true
  );
  expect(developmentFrom({ viteEnv: {}, nodeEnv: 'production', hasProcess: true })).toBe(false);
  expect(developmentFrom({ viteEnv: undefined, nodeEnv: undefined, hasProcess: false })).toBe(
    false
  );
});
