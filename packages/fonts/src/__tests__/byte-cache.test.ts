import { expect, spyOn, test } from 'bun:test';
import { fetchFontFile } from '../byte-cache.ts';

const file = {
  source: 'packaged',
  url: 'file:///example.ttf',
  hash: 'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  byteLength: 3,
} as const;

test('font admission checks only the returned byte range and still rejects a wrong digest', async () => {
  const data = new Uint8Array([0, 97, 98, 99, 0]);
  const fetcher = (async () => ({
    ok: true,
    bytes: async () => data.subarray(1, 4),
  })) as unknown as typeof fetch;
  await expect(fetchFontFile(file, fetcher)).resolves.toEqual(new Uint8Array([97, 98, 99]));
  await expect(fetchFontFile({ ...file, hash: 'sha256:wrong' }, fetcher)).rejects.toMatchObject({
    code: 'hashMismatch',
  });
});

test('a fetcher without bytes() still serves packaged fonts', async () => {
  const fetcher = (async () => ({
    ok: true,
    arrayBuffer: async () => new Uint8Array([97, 98, 99]).buffer,
  })) as unknown as typeof fetch;
  await expect(fetchFontFile(file, fetcher)).resolves.toEqual(new Uint8Array([97, 98, 99]));
});

test('one abort listener covers a batch of pending and cached faces and leaves after settlement', async () => {
  const { signal } = new AbortController();
  const added = spyOn(signal, 'addEventListener');
  const removed = spyOn(signal, 'removeEventListener');
  let requests = 0;
  const fetcher = (async () => {
    requests += 1;
    return new Response('abc');
  }) as unknown as typeof fetch;
  for (let pass = 0; pass < 2; pass++) {
    const reads = Array.from({ length: 16 }, () => fetchFontFile(file, fetcher, signal));
    expect(added).toHaveBeenCalledTimes(pass + 1);
    const results = await Promise.all(reads);
    expect(results).toHaveLength(16);
    expect(removed).toHaveBeenCalledTimes(pass + 1);
    expect(removed.mock.calls[pass]![1]).toBe(added.mock.calls[pass]![1]);
  }
  expect(requests).toBe(1);
});

test('one caller can cancel a batch without stopping another caller that needs the same file', async () => {
  const first = new AbortController();
  const second = new AbortController();
  let cancelled = 0;
  let requests = 0;
  const fetcher = ((_url: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      requests += 1;
      init?.signal?.addEventListener('abort', () => {
        cancelled += 1;
        reject(init.signal?.reason);
      });
    })) as typeof fetch;
  const reads = Array.from({ length: 16 }, () => fetchFontFile(file, fetcher, first.signal));
  const other = fetchFontFile(file, fetcher, second.signal);
  const reason = new Error('stop batch');
  first.abort(reason);
  for (const result of await Promise.allSettled(reads))
    expect(result).toEqual({ status: 'rejected', reason });
  expect(requests).toBe(1);
  expect(cancelled).toBe(0);
  second.abort(reason);
  await expect(other).rejects.toBe(reason);
  expect(cancelled).toBe(1);
});

test('cancelling a partially loaded batch keeps its completed face and stops the remaining fetch', async () => {
  const controller = new AbortController();
  const { signal } = controller;
  const added = spyOn(signal, 'addEventListener');
  const removed = spyOn(signal, 'removeEventListener');
  const fast = (async () => new Response('abc')) as unknown as typeof fetch;
  let stops = 0;
  const slow = ((_url: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        stops += 1;
        reject(init.signal?.reason);
      });
    })) as typeof fetch;
  const completed = fetchFontFile(file, fast, signal);
  const pending = [fetchFontFile(file, slow, signal), fetchFontFile(file, slow, signal)];
  const bytes = await completed;
  expect(added).toHaveBeenCalledTimes(1);
  expect(added).toHaveBeenCalledWith('abort', expect.any(Function), { once: true });
  expect(removed).not.toHaveBeenCalled();
  const reason = new Error('stop remaining faces');
  controller.abort(reason);
  // Some runtimes remove one-shot listeners internally. Others call removeEventListener.
  const removalsAtAbort = removed.mock.calls.length;
  expect(removalsAtAbort).toBeLessThanOrEqual(1);
  for (const result of await Promise.allSettled(pending))
    expect(result).toEqual({ status: 'rejected', reason });
  expect(stops).toBe(1);
  await expect(completed).resolves.toBe(bytes);
  expect(removed).toHaveBeenCalledTimes(removalsAtAbort);
});

test('an aborted request never starts a download or joins the cache', async () => {
  const controller = new AbortController();
  controller.abort(new Error('cancelled before loading'));
  let requests = 0;
  const fetcher = (async () => {
    requests += 1;
    return new Response('abc');
  }) as unknown as typeof fetch;
  await expect(fetchFontFile(file, fetcher, controller.signal)).rejects.toBe(
    controller.signal.reason
  );
  expect(requests).toBe(0);
});

test('a failed download removes the batch listener and leaves the cache open for a retry', async () => {
  const { signal } = new AbortController();
  const added = spyOn(signal, 'addEventListener');
  const removed = spyOn(signal, 'removeEventListener');
  let requests = 0;
  const fetcher = (async () => {
    requests += 1;
    return requests === 1 ? new Response(null, { status: 503 }) : new Response('abc');
  }) as unknown as typeof fetch;
  const reads = Array.from({ length: 16 }, () => fetchFontFile(file, fetcher, signal));
  const results = await Promise.allSettled(reads);
  expect(results.every((r) => r.status === 'rejected')).toBe(true);
  expect(added).toHaveBeenCalledTimes(1);
  expect(removed).toHaveBeenCalledTimes(1);
  await expect(fetchFontFile(file, fetcher, signal)).resolves.toEqual(new Uint8Array([97, 98, 99]));
  expect(requests).toBe(2);
  expect(added).toHaveBeenCalledTimes(2);
  expect(removed).toHaveBeenCalledTimes(2);
});

test('cancellation inside the fetcher stops its request before the first waiter joins', async () => {
  const controller = new AbortController();
  const reason = new Error('cancel during fetch');
  let stopped = false;
  const fetcher = ((_url: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        stopped = true;
        reject(init.signal?.reason);
      });
      controller.abort(reason);
    })) as typeof fetch;
  await expect(fetchFontFile(file, fetcher, controller.signal)).rejects.toBe(reason);
  expect(stopped).toBe(true);
});
