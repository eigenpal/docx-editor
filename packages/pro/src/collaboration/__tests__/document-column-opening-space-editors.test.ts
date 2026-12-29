/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The space above a later column (`w:cols`, CT_Columns, ECMA-376 Part 1 §17.6.4) of a continuous
// section (`w:type`, CT_SectType, §17.6.22) comes from two paragraphs (`w:spacing`, CT_Spacing,
// §17.3.1.33): the last one in the column before it, and the first one in it. The rule changes
// local layout only, so two editors that each change one paragraph must agree on the result.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt } from '@docx-editor.dev/core/layout';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('column-opening-space', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const section = (columns: number) =>
  '<w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="12240" w:h="7200"/>' +
  '<w:pgMar w:top="720" w:bottom="720" w:left="1440" w:right="1440" w:header="0" w:footer="0"/>' +
  `<w:cols w:num="${columns}" w:space="720"/></w:sectPr>`;
const paragraph = (text: string, spacing = 0, sectPr = '') =>
  `<w:p><w:pPr><w:widowControl w:val="0"/><w:spacing w:before="${spacing}" w:after="${spacing}" ` +
  `w:line="180" w:lineRule="exact"/>${sectPr}</w:pPr>` +
  `${text ? `<w:r><w:t>${text}</w:t></w:r>` : ''}</w:p>`;
/** Eight 9pt paragraphs in two balanced columns, with 4pt before and after each one. */
const BODY =
  paragraph('HOST', 0, section(1)) +
  Array.from({ length: 8 }, (_, index) => paragraph(`P${index}`, 80)).join('') +
  paragraph('', 0, section(2)) +
  paragraph('FOLLOW') +
  section(1);

test('two editors that change the spacing around a column advance agree on the opening', async () => {
  const peers = await harness.pair(zipDocument(BODY));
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
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const placed = (editor: Editor) => {
    const { pages } = editor.surface!.layout();
    expect(pages).toHaveLength(1);
    return pages[0]!.fragments.flatMap((fragment) =>
      fragment.kind === 'paragraph'
        ? fragment.lines.map((line) => ({
            text: line.spans.map((span) => span.text).join(''),
            box: line.box,
          }))
        : []
    );
  };
  /** How far the second column's first line sits below the top of the column region. */
  const opening = (editor: Editor) => {
    const lines = placed(editor);
    const line = (text: string) => lines.find((entry) => entry.text.startsWith(text))!.box;
    expect(line('P4').x).toBeGreaterThan(line('P0').x);
    return line('P4').y - (line('HOST').y + line('HOST').height);
  };
  /** Both editors and a reopened copy agree, and the later column opens at `gap`. */
  const converge = async (gap: number) => {
    sync();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    expect(placed(bob)).toEqual(placed(alice));
    const cold = createDocxEditor({
      container: document.createElement('div'),
      document: await alice.save(),
    });
    editors.push(cold);
    expect(placed(cold)).toEqual(placed(alice));
    expect(opening(alice)).toBeCloseTo(gap, 5);
  };
  const select = (editor: Editor, text: string) => {
    const at = placed(alice).findIndex((line) => line.text.startsWith(text));
    const position = { paragraphId: editor.surface!.session.paragraphIds()[at]!, offset: 2 };
    editor.surface!.setSelection({ anchor: position, head: position });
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

  await converge(0);

  // Alice changes the paragraph that opens the column while Bob changes the one above the advance.
  peers.pause();
  select(alice, 'P4');
  expect(alice.exec({ type: 'setParagraphFormat', spaceBeforePt: 6 }).ok).toBe(true);
  expect(opening(alice)).toBeCloseTo(2, 5);
  select(bob, 'P3');
  expect(bob.exec({ type: 'setParagraphFormat', spaceAfterPt: 1 }).ok).toBe(true);
  expect(bob.exec({ type: 'insertText', text: ' end' }).ok).toBe(true);
  expect(opening(bob)).toBeCloseTo(3, 5);
  sync();
  peers.resume();
  await converge(5);
  checkRemoteCaret();

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await converge(3);
  expect(alice.findMatches('P3 end')).toHaveLength(1);
  checkRemoteCaret();
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await converge(5);

  // Bob deletes the paragraph text above the advance while Alice types in the opening paragraph.
  peers.pause();
  expect(alice.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
  const last = bob.surface!.session.paragraphIds()[4]!;
  bob.surface!.setSelection({
    anchor: { paragraphId: last, offset: 0 },
    head: { paragraphId: last, offset: 6 },
  });
  expect(bob.exec({ type: 'deleteText' }).ok).toBe(true);
  sync();
  peers.resume();
  // The empty paragraph keeps its spacing, so the opening does not move.
  await converge(5);
  expect(alice.findMatches('P4!')).toHaveLength(1);
  expect(alice.findMatches('P3 end')).toHaveLength(0);
  checkRemoteCaret();
});
