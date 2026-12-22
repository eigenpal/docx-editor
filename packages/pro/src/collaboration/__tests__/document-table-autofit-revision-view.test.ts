/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two editors show the proposed result of an AutoFit table with tracked changes. Remote edits
// in a cell must give both editors, and a fresh open, the same columns.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import type { SemanticLayout } from '@docx-editor.dev/core/layout';
import { writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('table-autofit-view', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const STAMP = 'w:author="Ada" w:date="2026-01-01T00:00:00Z"';
const COLUMNS = 3;
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const TRACKED =
  `<w:del w:id="5" ${STAMP}><w:r><w:delText>removedcontent</w:delText></w:r></w:del>` +
  `<w:ins w:id="6" ${STAMP}>${run('added')}</w:ins>`;
const DOCUMENT =
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
  `<w:tblGrid>${'<w:gridCol w:w="900"/>'.repeat(COLUMNS)}</w:tblGrid>` +
  Array.from(
    { length: 8 },
    (_, row) =>
      `<w:tr>${Array.from(
        { length: COLUMNS },
        (_, column) =>
          `<w:tc><w:p>${run(`r${row}c${column}`)}${row === 0 && column === 2 ? TRACKED : ''}</w:p></w:tc>`
      ).join('')}</w:tr>`
  ).join('') +
  '</w:tbl><w:p/><w:sectPr/>';

const geometry = (layout: SemanticLayout) =>
  layout.pages.map((page) =>
    page.fragments.flatMap((fragment) =>
      fragment.kind !== 'table'
        ? []
        : fragment.rows.map((row) => ({
            box: row.box,
            cells: row.cells.map((placed) => ({
              box: placed.box,
              lines: placed.blocks.flatMap((block) =>
                block.kind === 'paragraph'
                  ? block.lines.map((line) => line.spans.map((span) => span.text).join(''))
                  : []
              ),
            })),
          }))
    )
  );

test('remote cell edits converge in the proposed view through conflicts, history, and reopen', async () => {
  const peers = await harness.pair(zipDocument(DOCUMENT));
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  expect(alice.surface!.revisionDisplayMode()).toBe('proposed');
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const converged = () => {
    sync();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    const shown = geometry(alice.surface!.layout());
    expect(geometry(bob.surface!.layout())).toEqual(shown);
    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: writeOoxmlPackage(left),
    });
    editors.push(reopened);
    expect(geometry(reopened.surface!.layout())).toEqual(shown);
    return shown;
  };
  const select = (editor: Editor, index: number, anchor: number, head = anchor) => {
    const paragraphId = editor.surface!.session.paragraphIds()[index]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: anchor },
      head: { paragraphId, offset: head },
    });
  };
  const at = (row: number, column: number) => row * COLUMNS + column;
  const opened = converged();

  // A remote word widens its column. A remote Enter rebuilds the cell.
  select(alice, at(3, 1), 4);
  alice.surface!.type('Extraordinarily');
  const widened = converged();
  expect(widened).not.toEqual(opened);
  alice.surface!.splitParagraph();
  converged();
  alice.surface!.type('after');
  const split = converged();

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged();
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expect(converged()).toEqual(split);

  // Each editor changes another cell while disconnected.
  select(alice, at(1, 0), 4);
  select(bob, bob.surface!.session.paragraphIds().length - 2, 0);
  peers.pause();
  alice.surface!.type('Concurrently');
  bob.surface!.type('Simultaneously');
  sync();
  peers.resume();
  converged();
  expect(bob.findMatches('Concurrently')).toHaveLength(1);
  expect(alice.findMatches('Simultaneously')).toHaveLength(1);

  // One editor deletes the wide word while the other types in it.
  select(alice, at(3, 1), 4, 4 + 'Extraordinarily'.length);
  select(bob, at(3, 1), 9);
  peers.pause();
  alice.surface!.deleteBackward();
  bob.surface!.type('Q');
  sync();
  peers.resume();
  converged();
  expect(alice.findMatches('Extraordinarily')).toHaveLength(0);
  expect(alice.findMatches('Q')).toHaveLength(1);
});
