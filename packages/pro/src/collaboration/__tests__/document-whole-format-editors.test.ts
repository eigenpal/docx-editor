/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Bold over a whole long document, with another editor typing at the same time.
//
// The editor that formats lays out the pages after its screen in the background. The other
// editor's text, the formatted runs, and undo must still reach both editors, and both must end
// on the same document and the same pages as a fresh open of it.

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { createDocumentCollaboration } from '../document-session.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { zipDocument } from './document-peer-support.ts';

let registeredDom = false;
beforeAll(() => {
  if (typeof document !== 'undefined') return;
  GlobalRegistrator.register();
  registeredDom = true;
});
afterAll(() => {
  if (registeredDom) GlobalRegistrator.unregister();
});

const source = Array.from(
  { length: 1200 },
  (_, index) => `<w:p><w:r><w:t>Paragraph ${index} with a few words</w:t></w:r></w:p>`
).join('');

async function settle(): Promise<void> {
  for (let i = 0; i < 40; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
}

/** A container inside a scroller that reports a one-page viewport at the top. */
function scrolledContainer(): { container: HTMLElement; remove(): void } {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 900 });
  const container = document.createElement('div');
  scroller.append(container);
  document.body.append(scroller);
  return { container, remove: () => scroller.remove() };
}

function boldRuns(xml: string): number {
  return (xml.match(/<w:b\/>/g) ?? []).length;
}

test('bold over the whole document converges while a peer types, and undoes on both', async () => {
  const { createDocxEditor } = await import('@docx-editor.dev/core/editor');
  const { unzipSync, strFromU8 } = await import('fflate');
  const a = new Y.Doc(),
    b = new Y.Doc();
  const leftRoom = await createDocumentCollaboration({
    ydoc: a,
    awareness: new Awareness(a),
    documentId: 'whole-format-editors',
    identity: { actorId: 'alice', name: 'Alice' },
    bootstrap: { kind: 'create', document: zipDocument(source) },
  });
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a), 'relay');
  const rightRoom = await createDocumentCollaboration({
    ydoc: b,
    awareness: new Awareness(b),
    documentId: 'whole-format-editors',
    identity: { actorId: 'bob', name: 'Bob' },
    bootstrap: { kind: 'join', timeoutMs: 5000 },
  });
  // Held updates, so both edits are concurrent.
  let paused = false;
  const held: [Y.Doc, Uint8Array][] = [];
  const relay = (target: Y.Doc) => (update: Uint8Array, origin: unknown) => {
    if (origin === 'relay') return;
    if (paused) held.push([target, update]);
    else Y.applyUpdate(target, update, 'relay');
  };
  a.on('update', relay(b));
  b.on('update', relay(a));
  const lc = scrolledContainer(),
    rc = scrolledContainer();
  const left = createDocxEditor({
    container: lc.container,
    document: leftRoom.document,
    modules: [collaborationModule({ session: leftRoom.session })],
  });
  const right = createDocxEditor({
    container: rc.container,
    document: rightRoom.document,
    modules: [collaborationModule({ session: rightRoom.session })],
  });
  const xmlOf = async (editor: typeof left): Promise<string> =>
    strFromU8(unzipSync(new Uint8Array((await editor.save())!))['word/document.xml']!);
  try {
    const original = await xmlOf(left);
    const leftSurface = left.surface!;
    const rightSurface = right.surface!;
    expect(leftSurface.layout().pages.length).toBeGreaterThan(10);

    paused = true;
    leftSurface.selectAll();
    leftSurface.toggleRunProperty('b');
    // The pages after Alice's screen finish in the background.
    expect(lc.container.hasAttribute('data-docx-layout-pending')).toBe(true);
    const last = rightSurface.session.paragraphIds().at(-1)!;
    rightSurface.setSelection({
      anchor: { paragraphId: last, offset: 0 },
      head: { paragraphId: last, offset: 0 },
    });
    expect(right.exec({ type: 'insertText', text: 'Bob ' }).ok).toBe(true);
    paused = false;
    for (const [target, update] of held.splice(0)) Y.applyUpdate(target, update, 'relay');
    await settle();

    const leftXml = await xmlOf(left);
    expect(await xmlOf(right)).toBe(leftXml);
    expect(leftXml).toContain('Bob Paragraph 1199');
    expect(boldRuns(leftXml)).toBeGreaterThanOrEqual(1200);
    expect(lc.container.hasAttribute('data-docx-layout-pending')).toBe(false);
    expect(leftSurface.layout().pages.length).toBe(rightSurface.layout().pages.length);

    // Alice's undo removes her bold on both editors and keeps Bob's text.
    expect(left.exec({ type: 'undo' }).ok).toBe(true);
    await settle();
    const undone = await xmlOf(right);
    expect(await xmlOf(left)).toBe(undone);
    expect(boldRuns(undone)).toBe(0);
    expect(undone).toContain('Bob Paragraph 1199');
    expect(boldRuns(original)).toBe(0);

    expect(left.exec({ type: 'redo' }).ok).toBe(true);
    await settle();
    expect(await xmlOf(right)).toBe(await xmlOf(left));
    expect(boldRuns(await xmlOf(right))).toBeGreaterThanOrEqual(1200);
  } finally {
    left.destroy();
    right.destroy();
    lc.remove();
    rc.remove();
  }
}, 120_000);
