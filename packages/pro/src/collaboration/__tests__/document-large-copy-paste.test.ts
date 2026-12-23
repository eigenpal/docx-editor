/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Alice copies a long range whose clipboard HTML builds in later steps, and Bob edits that range
// between two steps. The clipboard gets the range as it was at the copy. The range starts and
// ends inside a paragraph, and holds a table (`w:tbl`, CT_Tbl, ECMA-376 Part 1 §17.4.37) inside
// a block control (`w:sdt`, CT_SdtBlock, §17.5.2.29).

import { afterEach, beforeEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
type Editor = ReturnType<typeof createDocxEditor>;
let harness: ReturnType<typeof createPeerHarness>;
let restore: () => void;
let written: Promise<string>[];
const mounted: { editor: Editor; container: HTMLElement }[] = [];

beforeEach(() => {
  harness = createPeerHarness('large-copy-paste');
  written = [];
  class Item {
    constructor(readonly items: Record<string, Promise<Blob>>) {}
  }
  const realm = window as unknown as Record<string, unknown>;
  const saved = realm.ClipboardItem;
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  realm.ClipboardItem = Item;
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      write: async (items: Item[]) => {
        const html = items[0]!.items['text/html']!.then((blob) => blob.text());
        written.push(html);
        await html;
      },
    },
  });
  restore = () => {
    realm.ClipboardItem = saved;
    if (descriptor) Object.defineProperty(navigator, 'clipboard', descriptor);
    else delete (navigator as { clipboard?: unknown }).clipboard;
  };
});
afterEach(() => {
  for (const { editor, container } of mounted.splice(0)) {
    editor.destroy();
    container.remove();
  }
  harness.cleanup();
  restore();
});

function mount(options: Parameters<typeof createDocxEditor>[0]): Editor {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ ...options, container });
  mounted.push({ editor, container });
  return editor;
}

/** A copy of 400 paragraphs or more builds its HTML later. */
const LINES = 300;
const ROWS = 101;
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const lines = Array.from({ length: LINES }, (_, index) => `Clause ${index}`);
const cells = Array.from({ length: ROWS }, (_, index) => `Row ${index}`);
const body =
  p('Opening') +
  lines.map(p).join('') +
  '<w:sdt><w:sdtPr><w:id w:val="7"/></w:sdtPr><w:sdtContent><w:tbl><w:tblPr/>' +
  '<w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
  cells.map((text) => `<w:tr><w:tc><w:tcPr/>${p(text)}</w:tc></w:tr>`).join('') +
  `</w:tbl>${p('Total')}</w:sdtContent></w:sdt>` +
  p('Closing') +
  p('Target');

const text = (editor: Editor) => editor.surface!.session.bodyText().split('\n');

test('a large copy pastes the range as it was, while a peer edits that range', async () => {
  const pair = await harness.pair(zipDocument(body));
  const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
    peer.detach();
    return mount({
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
  }) as [Editor, Editor];
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const expectBoth = (expected: readonly string[]) => {
    flush();
    expect(text(alice)).toEqual([...expected]);
    expect(text(bob)).toEqual([...expected]);
    expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob.surface!.session.currentPackage())
    );
  };
  const ids = alice.surface!.session.paragraphIds();
  const original = text(alice);
  const pages = mounted[0]!.container.querySelector<HTMLElement>('.docx-pages')!;
  alice.surface!.setSelection({
    anchor: { paragraphId: ids[0]!, offset: 4 },
    head: { paragraphId: ids.at(-2)!, offset: 5 },
  });
  const data = new DataTransfer();
  pages.dispatchEvent(
    new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: data })
  );
  expect(data.getData('text/html')).toBe('');

  // Bob changes the first paragraph of the range before and during the build.
  let building = true;
  const build = (async () => {
    while (written.length === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    return written[0]!;
  })().finally(() => (building = false));
  let typed = 0;
  while (building && typed < 5) {
    const start = { paragraphId: bob.surface!.session.paragraphIds()[0]!, offset: 0 };
    bob.surface!.setSelection({ anchor: start, head: start });
    bob.surface!.type('b');
    typed += 1;
    flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  const html = await build;
  expect(typed).toBeGreaterThan(0);
  const edited = ['b'.repeat(typed) + original[0]!, ...original.slice(1)];
  expectBoth(edited);

  const end = { paragraphId: ids.at(-1)!, offset: original.at(-1)!.length };
  alice.surface!.setSelection({ anchor: end, head: end });
  const clip = new DataTransfer();
  clip.setData('text/html', html);
  clip.setData('text/plain', data.getData('text/plain'));
  pages.dispatchEvent(
    new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clip })
  );
  const pasted = [...edited.slice(0, -1), 'Targeting', ...original.slice(1, -2), 'Closi'];
  expectBoth(pasted);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expectBoth(edited);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expectBoth(pasted);

  const reopened = mount({ document: new Uint8Array(await bob.save()) });
  expect(text(reopened)).toEqual(pasted);
  expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(bob.surface!.session.currentPackage())
  );
}, 60_000);
