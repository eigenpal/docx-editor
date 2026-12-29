/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A paragraph of tabs (`w:tab`, CT_Empty, ECMA-376 Part 1, 17.3.3.32) and spaces moves below
// floating tables (`w:tblpPr`, CT_TblPPr, 17.4.57) that block its line. The rule changes local
// layout only, so both editors and a reopened copy place the line alike after each edit.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt, linesOf } from '@docx-editor.dev/core/layout';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('blocked-tab-line-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const paragraph = (content: string) =>
  '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/><w:tab w:val="left" w:pos="1440"/></w:tabs>' +
  '<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr>' +
  `${content}</w:p>`;
const text = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;

/** A floating table from 40pt to `bottom` on the page, at one side of the 540pt column. */
const floating = (label: string, width: number, bottom: number, side: 'left' | 'right') =>
  '<w:tbl><w:tblPr><w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="page" ' +
  `w:horzAnchor="margin" ${side === 'left' ? 'w:tblpX="0"' : 'w:tblpXSpec="right"'} w:tblpY="800"/>` +
  `<w:tblW w:w="${width * 20}" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>` +
  `<w:tblGrid><w:gridCol w:w="${width * 20}"/></w:tblGrid><w:tr>` +
  `<w:trPr><w:trHeight w:val="${(bottom - 40) * 20}" w:hRule="exact"/></w:trPr>` +
  `<w:tc><w:tcPr><w:tcW w:w="${width * 20}" w:type="dxa"/></w:tcPr>${paragraph(text(label))}` +
  '</w:tc></w:tr></w:tbl>';

const SOURCE = zipDocument(
  floating('Left', 329.4, 200, 'left') +
    floating('Right', 200.4, 100, 'right') +
    paragraph('<w:r><w:tab/><w:t xml:space="preserve">   </w:t><w:tab/></w:r>') +
    paragraph(text('Next')) +
    '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
    '<w:pgMar w:top="720" w:bottom="720" w:left="720" w:right="720"/></w:sectPr>'
);

/** The paragraph that holds the text, in document order of the body. */
const paragraphOf = (editor: Editor, value: string) =>
  linesOf(editor.surface!.layout()).find((line) =>
    line.spans
      .map((span) => span.text)
      .join('')
      .includes(value)
  )!.range.paragraphId;

const select = (editor: Editor, paragraphId: string, anchor: number, head = anchor) =>
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: anchor },
    head: { paragraphId, offset: head },
  });

const geometry = (editor: Editor) =>
  linesOf(editor.surface!.layout()).map((line) => [
    line.box,
    line.spans.map((span) => [span.text, span.box]),
  ]);

test('concurrent edits keep a blocked line of tabs in one place for both editors', async () => {
  const peers = await harness.pair(SOURCE);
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
  const tabs = paragraphOf(alice, '\t');
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const concurrently = (edit: () => void) => {
    peers.pause();
    edit();
    sync();
    peers.resume();
  };
  /** Both editors and a saved copy show `content`, with its first line at `top` on the page. */
  const converge = async (content: string, top: number) => {
    sync();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    const cold = createDocxEditor({
      container: document.createElement('div'),
      document: await alice.save(),
    });
    editors.push(cold);
    for (const editor of [alice, bob, cold]) {
      expect(geometry(editor)).toEqual(geometry(alice));
      const layout = editor.surface!.layout();
      const id = paragraphOf(editor, '\t');
      const lines = linesOf(layout).filter((line) => line.range.paragraphId === id);
      expect(lines.flatMap((line) => line.spans.map((span) => span.text)).join('')).toBe(content);
      expect(layout.pages[0]!.contentBox.y + lines[0]!.box.y).toBeCloseTo(top, 0);
    }
  };
  /** Bob places the remote caret of Alice where Alice sees it. */
  const checkRemoteCaret = () => {
    applyAwarenessUpdate(
      peers.bob.awareness,
      encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
      'test'
    );
    const { nodeId, offset } = peers.bob.room.session.remoteSelections()[0]!.head;
    const local = caretAt(alice.surface!.layout(), alice.surface!.state().selection.head);
    expect(local).toBeTruthy();
    expect(caretAt(bob.surface!.layout(), { paragraphId: nodeId, offset })).toEqual(local);
  };

  await converge('\t   \t', 100);
  select(alice, tabs, 5);
  checkRemoteCaret();

  // Alice adds a tab while Bob adds a space. The line still holds no visible content.
  concurrently(() => {
    expect(alice.exec({ type: 'insertText', text: '\t' }).ok).toBe(true);
    select(bob, tabs, 1);
    expect(bob.exec({ type: 'insertText', text: ' ' }).ok).toBe(true);
  });
  await converge('\t    \t\t', 100);
  checkRemoteCaret();
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await converge('\t    \t', 100);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await converge('\t    \t\t', 100);

  // Alice deletes the table on the right while Bob deletes the spaces. The line moves back up.
  concurrently(() => {
    select(alice, paragraphOf(alice, 'Right'), 0);
    expect(alice.exec({ type: 'deleteTable' }).ok).toBe(true);
    select(bob, tabs, 1, 5);
    expect(bob.exec({ type: 'deleteText' }).ok).toBe(true);
  });
  await converge('\t\t\t', 36);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await converge('\t\t\t', 100);
  select(alice, tabs, 1);
  checkRemoteCaret();
});
