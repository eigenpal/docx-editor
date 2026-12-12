/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A font answer that changes no face of the laid-out text keeps one participant's layout. A
// remote edit, a concurrent deletion, undo, and redo after it still converge, and that
// participant's pages equal a cold open of the saved bytes with the same fonts.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { sha256FontBytes } from '@docx-editor.dev/core/layout';
import { setDeferredLayoutForTest } from '../../../../core/src/editor/surface-deferred-layout.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('kept-font-layout-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const scrollers: HTMLElement[] = [];
const containers = new Map<Editor, HTMLElement>();
let restoreDeferredLayout: () => void;
beforeEach(() => {
  restoreDeferredLayout = setDeferredLayoutForTest(1, 0);
});
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const scroller of scrollers.splice(0)) scroller.remove();
  restoreDeferredLayout();
  harness.cleanup();
});

const bytes = new Uint8Array(
  readFileSync(
    new URL('../../../../core/src/layout/__tests__/fixtures/fonts/DejaVuSans.ttf', import.meta.url)
  )
);
const face = (weight: 400 | 700) => ({
  request: { family: 'Base Face', weight, style: 'normal' as const },
  id: `base-face-${weight}`,
  bytes,
  hash: sha256FontBytes(bytes),
  faceIndex: 0,
});
const BOTH = { sources: [face(400), face(700)] };

/** Short pages, so an edit near the top leaves later pages to a background pass. */
const BODY =
  Array.from(
    { length: 120 },
    (_, index) =>
      '<w:p><w:r><w:rPr><w:rFonts w:ascii="Base Face" w:hAnsi="Base Face"/></w:rPr>' +
      `<w:t>Paragraph ${index}</w:t></w:r></w:p>`
  ).join('') +
  '<w:sectPr><w:pgSz w:w="12240" w:h="4000"/>' +
  '<w:pgMar w:top="720" w:bottom="720" w:left="1440" w:right="1440"/></w:sectPr>';

/** Whether a background pass of `editor` still has later pages to lay out. */
const pending = (editor: Editor): boolean =>
  containers.get(editor)!.hasAttribute('data-docx-layout-pending');

function mount(options: Omit<Parameters<typeof createDocxEditor>[0], 'container'>): Editor {
  const element = container();
  const editor = createDocxEditor({ ...options, container: element });
  containers.set(editor, element);
  editors.push(editor);
  return editor;
}

function container(): HTMLElement {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 1000 });
  const element = document.createElement('div');
  scroller.append(element);
  document.body.append(scroller);
  scrollers.push(scroller);
  return element;
}

function linesOf(editor: Editor): string {
  return editor
    .surface!.layout()
    .pages.flatMap((page, index) =>
      page.fragments.flatMap((fragment) =>
        fragment.kind === 'paragraph'
          ? fragment.lines.map(
              (line) =>
                `${index}|${line.spans.map((span) => span.text).join('')}|${line.box.y}|${line.spans.map((span) => span.box.width.toFixed(3)).join(',')}`
            )
          : []
      )
    )
    .join('\n');
}

async function until(check: () => boolean, timeoutMs = 20_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('condition not reached in time');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const settled = (editor: Editor) =>
  until(
    () =>
      !editor.fontMeasurement().resolving &&
      !pending(editor) &&
      editor.fontMeasurement().measurer === 'shaped'
  );

test('a kept layout after a late font answer converges with remote edits', async () => {
  const peers = await harness.pair(zipDocument(BODY));
  let deliver = (): void => {};
  const open = (peer: typeof peers.alice, late: boolean) => {
    peer.detach();
    return mount({
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
      // Alice gets the regular face at once and the bold face later. No text is bold, so the
      // late answer changes no laid-out face.
      fonts: () =>
        late
          ? {
              sources: [face(400)],
              deferred: new Promise((resolve) => (deliver = () => resolve(BOTH))),
            }
          : BOTH,
    });
  };
  const alice = open(peers.alice, true);
  const bob = open(peers.bob, false);
  await until(() => alice.surface !== null && bob.surface !== null);
  await until(() => alice.fontMeasurement().measurer === 'shaped');
  await settled(bob);

  const split = (editor: Editor, index: number, offset: number) => {
    const paragraphId = editor.surface!.session.paragraphIds()[index]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset },
      head: { paragraphId, offset },
    });
    editor.surface!.splitParagraph();
  };
  const converged = async () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    // Both have the same fonts by now, so their pages equal a cold open with those fonts.
    const cold = mount({ document: new Uint8Array(await alice.save()), fonts: BOTH });
    await until(() => cold.surface !== null);
    await settled(cold);
    const expected = linesOf(cold);
    for (const editor of [alice, bob]) {
      await settled(editor);
      // A remote edit lays out in a later task.
      await until(() => linesOf(editor) === expected, 10_000).catch(() => undefined);
      expect(linesOf(editor)).toBe(expected);
      expect(pending(editor)).toBe(false);
    }
  };

  // Alice moves every later page, and the late faces arrive while her background pass waits.
  split(alice, 0, 4);
  expect(pending(alice)).toBe(true);
  deliver();
  await until(() => !alice.fontMeasurement().resolving);
  // Bob's edit reaches Alice after her layout was kept; a concurrent deletion follows.
  split(bob, 1, 3);
  await converged();
  split(alice, 0, 2);
  const ids = bob.surface!.session.paragraphIds();
  bob.surface!.setSelection({
    anchor: { paragraphId: ids[80]!, offset: 0 },
    head: { paragraphId: ids[81]!, offset: 0 },
  });
  bob.surface!.deleteSelection();
  await converged();

  alice.surface!.undo();
  await converged();
  alice.surface!.redo();
  await converged();
}, 60_000);
