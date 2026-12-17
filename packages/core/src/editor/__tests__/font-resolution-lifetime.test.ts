import { expect, spyOn, test } from 'bun:test';
import { createFontResolutionLifetime } from '../font-resolution-lifetime.ts';

test('opening the first document does not abort an unused font request', () => {
  const abort = spyOn(AbortController.prototype, 'abort');
  try {
    const lifetime = createFontResolutionLifetime();
    const first = lifetime.advance();
    first.cancelPrevious();
    expect(abort).not.toHaveBeenCalled();
    expect(first.current()).toBe(true);
    expect(first.signal).toBe(lifetime.capture().signal);
    lifetime.dispose();
    expect(first.signal.aborted).toBe(true);
  } finally {
    abort.mockRestore();
  }
});

test('a replaced request becomes stale before its abort listener can start another request', () => {
  const lifetime = createFontResolutionLifetime();
  const initial = lifetime.capture();
  initial.signal.addEventListener('abort', () => lifetime.advance().cancelPrevious());
  const second = lifetime.advance();
  expect(initial.current()).toBe(false);
  expect(initial.signal.aborted).toBe(false);
  second.cancelPrevious();
  expect(initial.signal.aborted).toBe(true);
  expect(second.signal.aborted).toBe(true);
  expect(lifetime.generation).toBe(2);
  expect(lifetime.capture().current()).toBe(true);
  lifetime.dispose();
});

test('disposal before the first font request still invalidates the lifetime', () => {
  const lifetime = createFontResolutionLifetime();
  lifetime.dispose();
  expect(lifetime.capture().current()).toBe(false);
});
