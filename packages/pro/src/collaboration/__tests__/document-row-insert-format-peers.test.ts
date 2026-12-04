/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A row inserted by one peer takes the face of its source cells' first characters in its new
// paragraph marks (`w:pPr/w:rPr`, ECMA-376 Part 1 §17.3.1.29; `w:tr`, §17.4.78), and the other
// peer receives the same row. A new cell holds only its mark until someone types in it, and
// the typed text takes the mark's face (§17.3.2.28). Both peers converge while the other one
// types in the source row, across undo and redo, when the source row's text is deleted, and
// after save and reopen.
import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { mainPart, packageFingerprint, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness('row-insert-format', { offlineEditing: true });
const editors: DocxEditorInstance[] = [],
  containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

const GARAMOND =
  '<w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"/><w:sz w:val="20"/></w:rPr>';
const cell = (text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p><w:r>${GARAMOND}<w:t>${text}</w:t></w:r></w:p></w:tc>`;
const DOCUMENT = zipDocument(
  '<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
    `<w:tr>${cell('Name')}${cell('Role')}</w:tr></w:tbl><w:p/><w:sectPr/>`
);
const MARK = `<w:pPr>${GARAMOND}</w:pPr>`;
const TYPED =
  /<w:r><w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"\/><w:sz w:val="20"\/><\/w:rPr><w:t>Ada<\/w:t><\/w:r>/;

function mount(peer: Peer, author: string, tracked = false) {
  peer.detach();
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({
    container,
    document: peer.room.document,
    author,
    modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
  });
  editors.push(editor);
  if (tracked) expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
  return editor;
}

function caret(editor: DocxEditorInstance, paragraph: number, offset: number) {
  const paragraphId = editor.surface!.session.paragraphIds()[paragraph]!;
  editor.surface!.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
}

for (const tracked of [false, true]) {
  test(`${tracked ? 'suggested' : 'plain'} row insertion reaches the peer with its face`, async () => {
    const pair = await harness.pair(DOCUMENT);
    const alice = mount(pair.alice, 'Alice', tracked),
      bob = mount(pair.bob, 'Bob');
    const xml = (editor: DocxEditorInstance) =>
      serializeOoxmlPart(mainPart(editor.surface!.session.currentPackage()));
    const rows = (editor: DocxEditorInstance) => xml(editor).match(/<w:tr\b.*?<\/w:tr>/g) ?? [];
    const converge = () => {
      pair.alice.room.session.flushPendingJournals();
      pair.bob.room.session.flushPendingJournals();
      expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
        packageFingerprint(bob.surface!.session.currentPackage())
      );
      expect(saveReopenDigest(alice.surface!.session.currentPackage())).toEqual(
        saveReopenDigest(bob.surface!.session.currentPackage())
      );
    };

    // Alice inserts a row below while Bob types in the source row.
    pair.pause();
    caret(alice, 0, 2);
    expect(alice.exec({ type: 'insertRow', where: 'below' }).ok).toBe(true);
    caret(bob, 1, 4);
    bob.surface!.type('s');
    pair.resume();
    converge();
    expect(rows(bob)).toHaveLength(2);
    expect(rows(bob)[1]!.split(MARK)).toHaveLength(3);
    expect(bob.surface!.session.bodyText()).toContain('Roles');

    // Bob types in the new row and gets the face.
    caret(bob, 2, 0);
    bob.surface!.type('Ada');
    converge();
    expect(rows(alice)[1]).toMatch(TYPED);
    // Each peer saves the typed cell with one run, and the untyped cell with its mark only.
    for (const editor of [alice, bob]) {
      const [typed, untyped] = rows(editor)[1]!.match(/<w:p\b.*?<\/w:p>/g)!;
      expect(typed!.match(/<w:r>/g)).toHaveLength(1);
      expect(untyped).not.toContain('<w:r>');
    }

    // Undo and redo of the insertion converge.
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    converge();
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converge();
    expect(rows(bob)).toHaveLength(1);
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    converge();
    expect(rows(bob)).toHaveLength(2);

    // Bob deletes the source row's text while Alice inserts another row from it.
    pair.pause();
    caret(alice, 0, 1);
    alice.exec({ type: 'insertRow', where: 'above' });
    const first = bob.surface!.session.paragraphIds()[0]!;
    bob.surface!.setSelection({
      anchor: { paragraphId: first, offset: 0 },
      head: { paragraphId: first, offset: 4 },
    });
    bob.surface!.deleteBackward();
    pair.resume();
    converge();

    const container = document.createElement('div');
    document.body.append(container);
    containers.push(container);
    const reopened = createDocxEditor({
      container,
      document: new Uint8Array(await alice.save()),
      modules: [reviewModule()],
    });
    editors.push(reopened);
    expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
      saveReopenDigest(alice.surface!.session.currentPackage())
    );
  });
}
