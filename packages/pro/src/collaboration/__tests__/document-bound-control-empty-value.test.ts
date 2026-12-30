/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// One participant clears a value that several content controls show (`w:dataBinding`, ECMA-376
// Part 1, §17.5.2.6). Every participant keeps the table cell that a control holds.

import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness('bound-control-empty-value', { offlineEditing: true });
const editors: DocxEditorInstance[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const STORE_ID = '{11111111-2222-3333-4444-555555555555}';
const NS = 'urn:example:form';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (content: string) =>
  '<w:sdt><w:sdtPr><w:placeholder><w:docPart w:val="NamePrompt"/></w:placeholder>' +
  `<w:dataBinding w:prefixMappings="xmlns:n='${NS}'" w:xpath="/n:form/n:name" w:storeItemID="${STORE_ID}"/>` +
  `<w:text/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const CELL_START =
  '<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="4000"/></w:tcPr><w:p><w:pPr><w:jc w:val="center"/></w:pPr>';

const fixture = () =>
  zipDocument(
    `<w:p>${control(run('Ann'))}</w:p><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>` +
      `<w:tr>${control(`${CELL_START}${run('Ann')}</w:p></w:tc>`)}</w:tr></w:tbl><w:p>${run('outside')}</w:p><w:sectPr/>`,
    {
      overrides:
        '<Override PartName="/customXml/itemProps1.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/>' +
        '<Override PartName="/word/glossary/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.glossary+xml"/>',
      documentRels:
        `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rId2" Type="${OFFICE}/customXml" Target="../customXml/item1.xml"/>` +
        `<Relationship Id="rId9" Type="${OFFICE}/glossaryDocument" Target="glossary/document.xml"/></Relationships>`,
      extraXml: {
        'word/glossary/document.xml':
          `<w:glossaryDocument xmlns:w="${W}"><w:docParts><w:docPart><w:docPartPr><w:name w:val="NamePrompt"/>` +
          '<w:category><w:name w:val="General"/><w:gallery w:val="placeholder"/></w:category></w:docPartPr>' +
          `<w:docPartBody><w:p>${run('Enter a name')}</w:p></w:docPartBody></w:docPart></w:docParts></w:glossaryDocument>`,
        'customXml/item1.xml': `<n:form xmlns:n="${NS}"><n:name>Ann</n:name></n:form>`,
        'customXml/itemProps1.xml': `<ds:datastoreItem ds:itemID="${STORE_ID}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs/></ds:datastoreItem>`,
        'customXml/_rels/item1.xml.rels': `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OFFICE}/customXmlProps" Target="itemProps1.xml"/></Relationships>`,
      },
    }
  );

async function pairUp() {
  const pair = await harness.pair(fixture());
  const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    containers.push(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [DocxEditorInstance, DocxEditorInstance];
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  /** Both sides show `lines`, when given, and hold the same document, with the cell in place. */
  const expectBoth = (lines?: string[]) => {
    flush();
    for (const editor of [alice, bob]) {
      const session = editor.surface!.session;
      if (lines) expect(session.bodyText().split('\n')).toEqual(lines);
      expect(
        serializeOoxmlPart(session.part()).replace(/ (?:w14:\w+|xmlns:\w+)="[^"]*"/g, '')
      ).toContain(CELL_START);
    }
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(left)).toBe(packageFingerprint(right));
    expect(saveReopenDigest(left)).toEqual(saveReopenDigest(right));
  };
  const selectName = (editor: DocxEditorInstance) => {
    const { paragraphId, start, end } = editor.surface!.layout().contentControls![0]!.range!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: start },
      head: { paragraphId, offset: end },
    });
  };
  return { pair, alice, bob, flush, expectBoth, selectName };
}

test('a cleared value keeps the cell of another control for every participant', async () => {
  const { pair, alice, bob, flush, expectBoth, selectName } = await pairUp();
  pair.pause();
  selectName(alice);
  alice.surface!.deleteBackward();
  const last = bob.surface!.session.paragraphIds().at(-1)!;
  bob.surface!.setSelection({
    anchor: { paragraphId: last, offset: 7 },
    head: { paragraphId: last, offset: 7 },
  });
  bob.surface!.type('!');
  flush();
  pair.resume();
  expectBoth(['Enter a name', 'Enter a name', 'outside!']);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expectBoth(['Ann', 'Ann', 'outside!']);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expectBoth(['Enter a name', 'Enter a name', 'outside!']);

  selectName(bob);
  bob.surface!.type('Zoe');
  expectBoth(['Zoe', 'Zoe', 'outside!']);
});

test('a value cleared while another participant edits its copy keeps the cell', async () => {
  const { pair, alice, bob, flush, expectBoth, selectName } = await pairUp();
  pair.pause();
  selectName(alice);
  alice.surface!.deleteBackward();
  const caret = { paragraphId: bob.surface!.session.paragraphIds()[1]!, offset: 3 };
  bob.surface!.setSelection({ anchor: caret, head: caret });
  bob.surface!.type('X');
  flush();
  pair.resume();
  expectBoth();
});
