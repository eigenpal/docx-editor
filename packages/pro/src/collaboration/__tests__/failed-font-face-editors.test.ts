/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A failed regular face is a local measurement and paint concern. Two shared editors whose
// regular file fails both measure regular text without the bold face, report the failure
// locally, and still converge through concurrent edits, undo, redo, save, and reopen.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor, loadFonts, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import type { EditorFontError } from '@docx-editor.dev/core/contracts/editor';
import { paragraphTextOf } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const boldBytes = new Uint8Array(
  readFileSync(
    new URL(
      '../../../../core/src/layout/__tests__/fixtures/fonts/DejaVuSans-Bold.ttf',
      import.meta.url
    )
  )
);

test('shared editors with a failed regular face measure regular text without the bold face', async () => {
  const harness = createPeerHarness('failed-font-face-editors');
  const fonts = await loadFonts({
    sources: [
      { url: '/fonts/Brand-Regular.ttf', family: 'Brand Sans', weight: 400, style: 'normal' },
      { url: '/fonts/Brand-Bold.ttf', family: 'Brand Sans', weight: 700, style: 'normal' },
    ],
    cacheName: '',
    fetcher: (async (url: string | URL | Request) =>
      String(url).endsWith('Bold.ttf')
        ? new Response(boldBytes.slice())
        : new Response('missing', { status: 404 })) as typeof fetch,
  });
  const views: { editor: DocxEditorInstance; container: HTMLElement; errors: EditorFontError[] }[] =
    [];
  const mount = (peer: Peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const errors: EditorFontError[] = [];
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
      fonts,
      onFontError: (error) => errors.push(error),
    });
    const view = { editor, container, errors };
    views.push(view);
    return view;
  };
  const waitFor = async (check: () => boolean) => {
    for (let n = 0; n < 300; n++) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw Error('Shared editor fonts did not settle');
  };
  const xml = async (editor: DocxEditorInstance) =>
    strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  const regular = { fontFamily: 'Brand Sans', bold: false, italic: false } as never;
  const bold = { fontFamily: 'Brand Sans', bold: true, italic: false } as never;
  try {
    const { alice, bob, pause, resume } = await harness.pair(
      zipDocument(
        '<w:p><w:r><w:rPr><w:rFonts w:ascii="Brand Sans" w:hAnsi="Brand Sans"/></w:rPr><w:t>AB</w:t></w:r></w:p>'
      )
    );
    const left = mount(alice),
      right = mount(bob);
    await waitFor(() =>
      views.every(
        (view) =>
          view.editor.fontMeasurement().measurer === 'shaped' &&
          !view.editor.fontMeasurement().resolving
      )
    );
    for (const view of [left, right]) {
      const measurer = view.editor.surface!.textMeasurer!();
      expect(measurer.hasMeasurableFont?.(regular)).toBe(false);
      expect(measurer.hasMeasurableFont?.(bold)).toBe(true);
      // Each editor reports its own failed load once; nothing reaches shared state.
      expect(view.errors.map((error) => [error.code, error.request?.weight])).toEqual([
        ['loadFailed', 400],
      ]);
    }
    const id = harness.paragraphIdAt(alice, 0);
    const select = (editor: DocxEditorInstance, offset: number, end = offset) =>
      editor.exec({
        type: 'setSelection',
        range: { anchor: { paragraphId: id, offset }, head: { paragraphId: id, offset: end } },
      });
    const sync = () => {
      alice.room.session.flushPendingJournals();
      bob.room.session.flushPendingJournals();
    };
    const expectShared = async (expected: string) => {
      sync();
      const leftPackage = left.editor.surface!.session.currentPackage();
      const rightPackage = right.editor.surface!.session.currentPackage();
      expect(packageFingerprint(rightPackage)).toBe(packageFingerprint(leftPackage));
      expect(saveReopenDigest(rightPackage)).toEqual(saveReopenDigest(leftPackage));
      for (const view of [left, right])
        expect(paragraphTextOf(view.editor.surface!.session.part(), id)).toBe(expected);
      expect(await xml(left.editor)).toBe(await xml(right.editor));
    };
    pause();
    select(left.editor, 0);
    select(right.editor, 2);
    expect(left.editor.exec({ type: 'insertText', text: 'L' }).ok).toBe(true);
    expect(right.editor.exec({ type: 'insertText', text: 'R' }).ok).toBe(true);
    sync();
    resume();
    await expectShared('LABR');
    expect(left.editor.exec({ type: 'undo' }).ok).toBe(true);
    await expectShared('ABR');
    expect(left.editor.exec({ type: 'redo' }).ok).toBe(true);
    await expectShared('LABR');
    pause();
    select(left.editor, 1, 3);
    select(right.editor, 2);
    expect(left.editor.exec({ type: 'deleteText' }).ok).toBe(true);
    expect(right.editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    sync();
    resume();
    await expectShared('LXR');
    for (const peer of [alice, bob])
      expect(JSON.stringify(peer.awareness.getLocalState())).not.toContain('Brand-Regular');
    const reopenContainer = document.createElement('div');
    const reopened = createDocxEditor({
      document: new Uint8Array(await right.editor.save()),
      container: reopenContainer,
    });
    views.push({ editor: reopened, container: reopenContainer, errors: [] });
    expect(reopened.surface!.session.bodyText()).toContain('LXR');
  } finally {
    for (const view of views) {
      view.editor.destroy();
      view.container.remove();
    }
    harness.cleanup();
  }
}, 15000);
