// The write-lock announcer reads the last finished layout, as `snapshot().writeLock` does.
//
// The announcer checks the lock in a microtask after each state tick. Typing over a range that
// covers a table of contents (the TOC field, `w:fldChar`, ECMA-376 Part 1, 17.16.18 and
// 17.16.5.68) removes it first, and that probe reads the layout's reading order. A plain read
// there ran a pending layout pass to the end, so after Select All and Bold (`b`, CT_OnOff,
// 17.3.2.1) on a long document the whole pass ran before the first frame of the edit. A read
// while a pass is pending makes its publish report again, so the check runs again later.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { announceWriteLocks } from '../write-lock-announcer.ts';
import type { WriteLockInputs } from '../write-lock.ts';

test('the announcer derives the lock inside a published read of the surface', async () => {
  let published = 0;
  const derivedIn: boolean[] = [];
  const host = document.createElement('div');
  document.body.append(host);
  const surface = {
    hostElement: () => host,
    readPublished<T>(read: () => T): T {
      published += 1;
      try {
        return read();
      } finally {
        published -= 1;
      }
    },
    session: {
      get editable() {
        derivedIn.push(published > 0);
        return false;
      },
    },
  };
  let tick: () => void = () => undefined;
  const stop = announceWriteLocks(
    () => undefined,
    {
      onStateTick(handler) {
        tick = handler;
        return () => undefined;
      },
    },
    () =>
      ({
        container: host,
        surface,
        hostMode: undefined,
        editingMode: 'edit',
      }) as unknown as WriteLockInputs
  );
  try {
    tick();
    await Promise.resolve();
    expect(derivedIn.length).toBeGreaterThan(0);
    expect(derivedIn.every(Boolean)).toBe(true);
  } finally {
    stop();
    host.remove();
  }
});
