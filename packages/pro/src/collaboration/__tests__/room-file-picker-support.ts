/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, spyOn } from 'bun:test';
import type { Editor } from '@docx-editor.dev/core/contracts/editor';
import { createPeerHarness, zipDocument } from './document-peer-support';
import type { DocumentCollaborationHandle } from '../document-session';

export const SOURCE = zipDocument('<w:p><w:r><w:t>Room document</w:t></w:r></w:p>');

interface MountedMenu {
  container: HTMLElement;
  update(action: () => void): Promise<void>;
  unmount(): void;
}

/** One peer uses the packaged picker. The other supplies a host action that can leave the room. */
export async function checkRoomFileOpen(
  name: string,
  mount: (room: DocumentCollaborationHandle, onOpen?: () => void) => Promise<MountedMenu>
): Promise<void> {
  const harness = createPeerHarness(name, { offlineEditing: true });
  const views: MountedMenu[] = [];
  let opens = 0;
  try {
    const { alice, bob } = await harness.pair(SOURCE);
    alice.detach();
    bob.detach();
    views.push(await mount(alice.room));
    views.push(
      await mount(bob.room, () => {
        opens++;
      })
    );
    for (const [index, view] of views.entries()) {
      const host = index === 1;
      const picker = view.container.querySelector<HTMLInputElement>('input[accept*=".docx"]')!;
      let clicks = 0;
      picker.addEventListener('click', () => {
        clicks++;
      });
      const pages = view.container.querySelector<HTMLElement>('.docx-pages')!;
      const key = new KeyboardEvent('keydown', {
        key: 'o',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      await view.update(() => {
        pages.dispatchEvent(key);
      });
      // The default browser action can navigate away from the editor, even
      // when the application did not activate its own file picker.
      expect(key.defaultPrevented).toBe(true);
      expect(clicks).toBe(0);
      expect(opens).toBe(host ? 1 : 0);

      await view.update(() =>
        view.container
          .querySelector<HTMLElement>('[data-menu="file"] .docx-menubar__trigger')!
          .click()
      );
      const open = view.container.querySelector<HTMLElement>('[data-slot="file.open"]')!;
      expect(open.getAttribute('aria-disabled')).toBe(host ? null : 'true');
      await view.update(() => open.click());
      expect(clicks).toBe(0);
      expect(opens).toBe(host ? 2 : 0);

      // A file picker opened before the session attached can still dispatch a change.
      let reads = 0;
      const file = {
        name: 'other.docx',
        arrayBuffer: async () => {
          reads++;
          return SOURCE.buffer;
        },
      };
      Object.defineProperty(picker, 'files', { configurable: true, value: [file] });
      await view.update(() => {
        picker.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(reads).toBe(0);
    }
  } finally {
    for (const view of views) view.unmount();
    harness.cleanup();
  }
}

/** Hold the file read open while the same editor changes its session status. */
export async function checkDeferredOpen(
  container: HTMLElement,
  editor: Editor,
  opened: string[],
  update: (run: () => void) => Promise<void>
) {
  const picker = container.querySelector<HTMLInputElement>('input[accept*=".docx"]')!;
  const snapshot = editor.snapshot();
  expect(snapshot.collaborationStatus).toBe('inactive');
  const read = Promise.withResolvers<ArrayBuffer>();
  let started = false;
  const file = {
    name: 'local.docx',
    arrayBuffer: () => {
      started = true;
      return read.promise;
    },
  };
  Object.defineProperty(picker, 'files', { configurable: true, value: [file] });
  await update(() => {
    picker.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(started).toBe(true);
  const status = spyOn(editor, 'snapshot').mockReturnValue({
    ...snapshot,
    collaborationStatus: 'ready',
  });
  const load = spyOn(editor, 'load');
  try {
    await update(() => read.resolve(SOURCE.slice().buffer));
    expect(load).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  } finally {
    load.mockRestore();
    status.mockRestore();
  }
  // With no session, the normal picker still reports the file and loads it.
  await update(() => {
    picker.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(opened).toEqual(['local.docx']);
}
