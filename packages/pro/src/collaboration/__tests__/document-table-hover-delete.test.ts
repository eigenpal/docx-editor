/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The table hover "−" deletes a row or a column for two collaborating editors: concurrent
// typing in the deleted row, undo and redo, and save and reopen converge (#2317).
import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { paragraphTextOf, writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness('table-hover-delete-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
/** The editor paints at 100% zoom: 96 CSS pixels per 72 points. */
const PX_PER_PT = 96 / 72;
const editors: Editor[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const tc = (text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${p(text)}</w:tc>`;
const body =
  '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `<w:tr>${tc('A1')}${tc('B1')}</w:tr><w:tr>${tc('A2')}${tc('B2')}</w:tr>` +
  `<w:tr>${tc('A3')}${tc('B3')}</w:tr></w:tbl>${p('after')}`;

async function pair() {
  const peers = await harness.pair(zipDocument(body));
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    containers.push(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    const pages = container.querySelector<HTMLElement>('.docx-pages')!;
    Object.defineProperty(pages, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 0, top: 0, right: 1000, bottom: 1000, width: 1000, height: 1000 }),
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const converge = () => {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(left)).toBe(packageFingerprint(right));
    expect(saveReopenDigest(left)).toEqual(saveReopenDigest(right));
    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: writeOoxmlPackage(left),
    });
    try {
      expect(cellTexts(reopened)).toEqual(cellTexts(alice));
    } finally {
      reopened.destroy();
    }
  };
  return { alice, bob, peers, flush, converge };
}

function cellTexts(editor: Editor): string[] {
  const session = editor.surface!.session;
  return session.paragraphIds().map((id) => paragraphTextOf(session.part(), id) ?? '');
}

function table(editor: Editor) {
  const found = editor
    .surface!.layout()
    .pages[0]!.fragments.find((fragment) => fragment.kind === 'table');
  if (!found || found.kind !== 'table') throw new Error('expected a table');
  return found;
}

/** Hover the row "+" of `rowIndex` (or the column "+" of `column`) and press its "−". */
function pressDelete(editor: Editor, at: { row: number } | { column: number }): void {
  const surface = editor.surface!;
  const page = surface.layout().pages[0]!;
  const laid = table(editor);
  const pages = surface.hostElement().querySelector<HTMLElement>('.docx-pages')!;
  const point =
    'row' in at
      ? {
          x: laid.box.x + 4,
          y: laid.rows[at.row]!.box.y + laid.rows[at.row]!.box.height / 2,
        }
      : {
          x: laid.box.x + (laid.columnEdges[at.column]! + laid.columnEdges[at.column + 1]!) / 2,
          y: laid.box.y - 6,
        };
  pages.dispatchEvent(
    new PointerEvent('pointermove', {
      bubbles: true,
      pointerId: 1,
      pointerType: 'mouse',
      clientX: (page.contentBox.x + point.x) * PX_PER_PT,
      clientY: (page.contentBox.y + point.y) * PX_PER_PT,
    })
  );
  const selector = 'row' in at ? '.docx-table-delete-row' : '.docx-table-delete-column';
  const button = surface.hostElement().querySelector<HTMLButtonElement>(selector);
  if (!button) throw new Error(`no ${selector}`);
  button.click();
}

test('a row deleted from the hover control converges with typing in it, undo, and reopen', async () => {
  const { alice, bob, peers, flush, converge } = await pair();
  const a2 = bob.surface!.session.paragraphIds()[2]!;
  peers.pause();
  bob.surface!.setSelection({
    anchor: { paragraphId: a2, offset: 2 },
    head: { paragraphId: a2, offset: 2 },
  });
  pressDelete(alice, { row: 1 });
  bob.surface!.type(' typed');
  flush();
  peers.resume();
  converge();
  expect(cellTexts(alice)).toEqual(['A1', 'B1', 'A3', 'B3', 'after']);

  alice.surface!.undo();
  converge();
  expect(cellTexts(bob).slice(0, 2)).toEqual(['A1', 'B1']);
  expect(cellTexts(bob)).toContain('A3');
  expect(cellTexts(bob).some((text) => text.startsWith('A2'))).toBe(true);

  alice.surface!.redo();
  converge();
  expect(cellTexts(bob).some((text) => text.startsWith('A2'))).toBe(false);
});

test('a column deleted from the hover control converges for both editors', async () => {
  const { alice, bob, converge } = await pair();
  pressDelete(bob, { column: 0 });
  converge();
  expect(cellTexts(alice)).toEqual(['B1', 'B2', 'B3', 'after']);
});
