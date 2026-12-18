import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { CollaborationFailure } from '@docx-editor.dev/core/collaboration';
import { RoomJoinError, usePendingEditWarning } from './RoomRecovery';

test('the shared room controls resolve the React adapter without TypeScript aliases', () => {
  // The shared directory sits outside each Vite application's node_modules lookup path.
  // Node resolves the package exports even before the workspace builds the entry files.
  const resolved = execFileSync(
    'node',
    ['--input-type=module', '-e', "console.log(import.meta.resolve('@docx-editor.dev/react'))"],
    { cwd: import.meta.dir, encoding: 'utf8' }
  );
  expect(resolved).toContain('/react/');
});

test('a join offers the correct recovery action without exposing credentials', () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  let retries = 0;
  const show = (code: CollaborationFailure['code']) => {
    flushSync(() =>
      root.render(
        createElement(RoomJoinError, {
          serverUrl: 'wss://user:secret@rooms.example.test',
          failure: { code, detail: 'secret' },
          onRetry: () => {
            retries++;
          },
        })
      )
    );
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(code);
    expect(host.textContent).not.toContain('secret');
    return host.querySelector('button');
  };
  try {
    expect(show('collaboration-client-outdated')?.textContent).toBe('Reload tab');
    for (const code of [
      'room-upgrade-pending',
      'collaboration-server-outdated',
      'initialization-timeout',
    ] as const) {
      const button = show(code);
      expect(button?.textContent).toBe('Try again');
      button?.click();
    }
    expect(retries).toBe(3);
    expect(show('collaboration-format-mismatch')).toBeNull();
    expect(host.querySelector('a')?.href).toContain('/collaboration-versions');
    expect(show('saved-room-unavailable')).toBeNull();
  } finally {
    root.unmount();
  }
});

test('the tab warns only while there are unacknowledged edits', () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  function Room({ count }: { count: number }) {
    usePendingEditWarning(count);
    return null;
  }
  const warned = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  try {
    for (const count of [0, 3, 1, 0, 1]) {
      flushSync(() => root.render(createElement(Room, { count })));
      expect(warned()).toBe(count > 0);
    }
  } finally {
    root.unmount();
  }
  expect(warned()).toBe(false);
});
