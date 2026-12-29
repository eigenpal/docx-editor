/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two editors on one room agree on an AutoFit column that a trailing w:ind (CT_Ind, ECMA-376
// Part 1 §17.3.1.12) narrows in compatibility mode 14.
import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import {
  R,
  REL,
  W,
  createPeerHarness,
  nodeText,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';
import { collectKind, loadPackage, packageFingerprint } from './document-support.ts';

const harness = createPeerHarness('autofit-trailing-indent', { offlineEditing: true });
const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
  harness.cleanup();
});

const WORD = 'MMMMMMMMMMMMMMMM';
const STATED_PT = 30;

const cell = (width: number, text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>` +
  `<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;

const bytes = zipDocument(
  '<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="600"/><w:gridCol w:w="5400"/></w:tblGrid>' +
    `<w:tr>${cell(600, WORD)}${cell(5400, 'x')}</w:tr></w:tbl><w:p/>`,
  {
    overrides:
      '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
    documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
    extraXml: {
      'word/settings.xml':
        `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" ` +
        'w:uri="http://schemas.microsoft.com/office/word" w:val="14"/></w:compat></w:settings>',
    },
  }
);

function open(document_: Uint8Array, author: string, peer?: Peer): DocxEditorInstance {
  peer?.detach();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const editor = createDocxEditor({
    container,
    author,
    document: document_,
    fonts: [],
    modules: peer ? [collaborationModule({ session: peer.room.session })] : [],
  });
  closers.push(() => {
    editor.destroy();
    container.remove();
  });
  return editor;
}

const firstParagraph = (editor: DocxEditorInstance) =>
  collectKind(editor.surface!.session.currentPackage(), 'paragraph')[0]!;

function firstColumnPt(editor: DocxEditorInstance): number {
  for (const fragment of editor.surface!.layout().pages[0]!.fragments)
    if (fragment.kind === 'table') return fragment.rows[0]!.cells[0]!.box.width;
  throw new Error('no table on the first page');
}

function select(editor: DocxEditorInstance, start: number, end = start): void {
  const paragraphId = firstParagraph(editor).id;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: start },
    head: { paragraphId, offset: end },
  });
}

function indentRight(editor: DocxEditorInstance, twips: number): void {
  select(editor, 0);
  expect(editor.surface!.setParagraphFormat({ indentRightTwips: twips })).toBe(true);
}

test('two editors share a column width that a negative trailing indent narrows', async () => {
  const pair = await harness.pair(bytes);
  const alice = open(pair.alice.room.document, 'Alice', pair.alice);
  const bob = open(pair.bob.room.document, 'Bob', pair.bob);
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const expectShared = (width: number) => {
    flush();
    expect(firstColumnPt(alice)).toBeCloseTo(width, 6);
    expect(firstColumnPt(bob)).toBeCloseTo(width, 6);
    expect(packageFingerprint(bob.surface!.session.currentPackage())).toBe(
      packageFingerprint(alice.surface!.session.currentPackage())
    );
  };

  const unindented = firstColumnPt(alice);
  expect(unindented).toBeGreaterThan(STATED_PT + 30);
  indentRight(alice, -200);
  expectShared(unindented - 10);

  // Bob types in the word while Alice, out of contact, moves the indent further.
  pair.pause();
  indentRight(alice, -400);
  select(bob, WORD.length);
  expect(bob.exec({ type: 'insertText', text: 'M' }).ok).toBe(true);
  flush();
  const typed = firstColumnPt(bob) + 10;
  expect(typed).toBeGreaterThan(unindented);
  pair.resume();
  expectShared(typed - 20);
  expect(nodeText(firstParagraph(alice))).toBe(`${WORD}M`);

  // Undo takes back only Alice's indent. Bob's character stays.
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expectShared(typed - 10);
  expect(nodeText(firstParagraph(bob))).toBe(`${WORD}M`);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expectShared(typed - 20);

  const late = await harness.joinDetached(pair.alice, 'late-reader');
  expect(firstColumnPt(open(late.room.document, 'Late', late))).toBeCloseTo(typed - 20, 6);
  for (const editor of [alice, bob]) {
    const saved = new Uint8Array(await editor.save());
    expect(nodeText(collectKind(loadPackage(saved), 'paragraph')[0]!)).toBe(`${WORD}M`);
    expect(firstColumnPt(open(saved, 'Reader'))).toBeCloseTo(typed - 20, 6);
  }
});

test('a column returns to its stated width when a peer deletes the word during an indent', async () => {
  const pair = await harness.pair(bytes);
  const alice = open(pair.alice.room.document, 'Alice', pair.alice);
  const bob = open(pair.bob.room.document, 'Bob', pair.bob);
  pair.pause();
  indentRight(alice, -600);
  select(bob, 0, WORD.length);
  bob.surface!.deleteBackward();
  pair.alice.room.session.flushPendingJournals();
  pair.bob.room.session.flushPendingJournals();
  pair.resume();
  for (const editor of [alice, bob]) {
    expect(nodeText(firstParagraph(editor))).toBe('');
    expect(firstColumnPt(editor)).toBeCloseTo(STATED_PT, 6);
  }
  expect(packageFingerprint(bob.surface!.session.currentPackage())).toBe(
    packageFingerprint(alice.surface!.session.currentPackage())
  );
});
