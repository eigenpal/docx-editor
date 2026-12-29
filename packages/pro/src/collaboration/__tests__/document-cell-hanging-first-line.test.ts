/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two participants edit a paragraph whose w:hanging (CT_Ind, ECMA-376 Part 1 §17.3.1.12) is
// wider than its w:tc (CT_Tc, §17.4.65). The first line holds only the characters that the cell
// has room for, so an edit by either participant moves the line breaks. Both participants, a
// participant who joins later, and a saved copy break the lines at the same places.

import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '@docx-editor.dev/core/layout';
import { writeOoxmlPackage, type OoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, walk, zipDocument } from './document-peer-support.ts';
import { loadPackage, packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
type Editor = ReturnType<typeof createDocxEditor>;

const harness = createPeerHarness(
  'cell-hanging-first-line',
  { offlineEditing: true },
  { alice: 1, bob: 2 }
);
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
  setSystemTime();
});

let now = 1_800_000_000_000;
/** Move past the shared undo manager's capture window, so the next edit is its own step. */
function later(): void {
  now += 2_000;
  setSystemTime(new Date(now));
}

const SIZE = '<w:rPr><w:sz w:val="22"/></w:rPr>';
// A 22.5pt cell with 5.4pt margins holds one 6.12pt character on each line.
const BODY_XML =
  '<w:tbl><w:tblPr><w:tblW w:w="450" w:type="dxa"/><w:tblLayout w:type="fixed"/>' +
  '<w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/>' +
  '</w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="450"/></w:tblGrid>' +
  '<w:tr><w:tc><w:tcPr><w:tcW w:w="450" w:type="dxa"/></w:tcPr>' +
  `<w:p><w:pPr><w:ind w:left="342" w:hanging="342"/>${SIZE}</w:pPr>` +
  `<w:r>${SIZE}<w:t>1</w:t></w:r></w:p></w:tc></w:tr></w:tbl>` +
  '<w:p><w:r><w:t>After</w:t></w:r></w:p><w:sectPr/>';

const measurer = createFixedMeasurer(6.12, 14);

/** The text of each line of the cell, with the reuse that `session` holds. */
function cellLines(pkg: OoxmlPackage, session = createLayoutSession()): string[] {
  const layout = layoutSemanticDocument(pkg.parts.get(pkg.mainDocumentPart)!, 0, {
    measurer,
    session,
    compatibilityMode: 15,
  });
  return layout.pages
    .flatMap((page) => page.fragments)
    .flatMap((fragment) => (fragment.kind === 'table' ? fragment.rows : []))
    .flatMap((row) => row.cells)
    .flatMap((cell) => cell.blocks)
    .flatMap((block) => (block.kind === 'paragraph' ? block.lines : []))
    .map((line) => line.spans.map((span) => span.text).join(''));
}

/** Put the caret in the cell paragraph, which is the first paragraph of the document. */
function select(editor: Editor, offset: number): void {
  const pkg = editor.surface!.session.currentPackage();
  let paragraphId: string | undefined;
  walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node) => {
    if (node.kind === 'paragraph') paragraphId ??= node.id;
  });
  if (!paragraphId) throw new Error('no cell paragraph');
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset },
  });
}

test('two participants see the same first line in a cell narrower than its hanging indent', async () => {
  const pair = await harness.pair(zipDocument(BODY_XML));
  const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
    peer.detach();
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  const sessions = [createLayoutSession(), createLayoutSession()];
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const expectBoth = (step: string, lines: readonly string[]) => {
    flush();
    const packages = [alice, bob].map((editor) => editor.surface!.session.currentPackage());
    expect(packageFingerprint(packages[0]!), step).toBe(packageFingerprint(packages[1]!));
    for (const [index, pkg] of packages.entries()) {
      expect(cellLines(pkg, sessions[index]), step).toEqual([...lines]);
      expect(cellLines(pkg), `${step}, fresh layout`).toEqual([...lines]);
    }
  };
  expectBoth('open', ['1']);

  later();
  select(alice, 1);
  alice.surface!.type('2');
  expectBoth('alice types', ['1', '2']);

  // Apart, Alice adds a character at the end while Bob deletes the first line's character.
  pair.pause();
  later();
  select(alice, 2);
  alice.surface!.type('3');
  select(bob, 1);
  bob.surface!.deleteBackward();
  flush();
  pair.resume();
  expectBoth('concurrent edits', ['2', '3']);

  later();
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  expectBoth('bob undoes', ['1', '2', '3']);
  later();
  expect(bob.exec({ type: 'redo' }).ok).toBe(true);
  expectBoth('bob redoes', ['2', '3']);

  const carol = await harness.join(pair.bob, 'carol');
  expect(cellLines(harness.packageOf(carol))).toEqual(['2', '3']);
  const saved = writeOoxmlPackage(alice.surface!.session.currentPackage());
  expect(cellLines(loadPackage(saved))).toEqual(['2', '3']);
});
