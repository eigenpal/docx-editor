/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Unequal columns (`w:cols`, CT_Columns, ECMA-376 Part 1 §17.6.4; `w:col`, CT_Column, §17.6.3)
// before a continuous section (`w:type`, CT_SectType, §17.6.22) take a height that follows the
// width of the first column. Mode 15 changes it in line steps, and older modes by the average
// line height (`w:spacing`, CT_Spacing, §17.3.1.33). The rules change local layout only, so two
// editors that change different paragraphs must place the same lines in each column.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt } from '@docx-editor.dev/core/layout';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, R, REL, W, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('column-widths', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const section = (columns: string) =>
  '<w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="12240" w:h="7200"/>' +
  '<w:pgMar w:top="720" w:bottom="720" w:left="1440" w:right="1440" w:header="0" w:footer="0"/>' +
  `${columns}</w:sectPr>`;
const ONE = section('<w:cols w:space="720"/>');
const UNEQUAL = section(
  '<w:cols w:num="2" w:equalWidth="0"><w:col w:w="3600" w:space="720"/><w:col w:w="5040"/></w:cols>'
);
const paragraph = (text: string, height: number, sectPr = '') =>
  '<w:p><w:pPr><w:widowControl w:val="0"/>' +
  `<w:spacing w:before="0" w:after="0" w:line="${height}" w:lineRule="exact"/>${sectPr}</w:pPr>` +
  `${text ? `<w:r><w:t>${text}</w:t></w:r>` : ''}</w:p>`;
const documentOf = (mode: number, heights: readonly number[]) =>
  zipDocument(
    paragraph('HOST', 200, ONE) +
      heights.map((height, index) => paragraph(`Line${index}`, height)).join('') +
      paragraph('', 20, UNEQUAL) +
      paragraph('FOLLOW', 200) +
      ONE,
    {
      overrides:
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
      documentRels: `<Relationships xmlns="${REL}"><Relationship Id="settings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
      extraXml: {
        'word/settings.xml':
          `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" ` +
          `w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/></w:compat></w:settings>`,
      },
    }
  );

/** The region height in points before and after a split adds a second first line. */
const CASES = [
  { mode: 15, heights: [200, 200, 200, 200, 120, 200, 200, 200], before: 40, after: 50 },
  // Mode 15 would put five and six of these lines in the first column.
  { mode: 14, heights: [160, 240, 240, 200, 140, 240, 240, 140], before: 42, after: 50 },
];

test.each(CASES)('two editors agree on unequal columns in mode $mode', async (example) => {
  const { before, after } = example;
  const peers = await harness.pair(documentOf(example.mode, example.heights));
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
  /** The lines in each column, and the height of the region above the next section. */
  const columns = (editor: Editor) => {
    const lines = placed(editor);
    const host = lines[0]!.box;
    const at = lines.findIndex((line) => line.text.startsWith('FOLLOW'));
    const body = lines.slice(1, at).filter((line) => line.box.height > 1);
    const first = body.filter((line) => line.box.x === host.x).length;
    const height = lines[at]!.box.y - (host.y + host.height);
    return { counts: [first, body.length - first], height };
  };
  const expected = (counts: readonly number[], height: number) => ({
    counts: [...counts],
    height: expect.closeTo(height, 5),
  });
  /** Both editors and a reopened copy agree on the columns. */
  const converge = async (counts: readonly number[], height: number) => {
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
    expect(columns(alice)).toEqual(expected(counts, height));
  };
  const select = (editor: Editor, text: string, from: number, to = from) => {
    const at = placed(editor).findIndex((line) => line.text.startsWith(text));
    const paragraphId = editor.surface!.session.paragraphIds()[at]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: from },
      head: { paragraphId, offset: to },
    });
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

  await converge([4, 4], before);

  // Alice adds a line to the first column while Bob types in the second one.
  peers.pause();
  select(alice, 'Line0', 2);
  expect(alice.exec({ type: 'splitParagraph' }).ok).toBe(true);
  expect(columns(alice)).toEqual(expected([5, 4], after));
  select(bob, 'Line6', 5);
  expect(bob.exec({ type: 'insertText', text: ' end' }).ok).toBe(true);
  expect(columns(bob)).toEqual(expected([4, 4], before));
  sync();
  peers.resume();
  await converge([5, 4], after);
  checkRemoteCaret();

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await converge([4, 4], before);
  expect(alice.findMatches('Line6 end')).toHaveLength(1);
  checkRemoteCaret();
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await converge([5, 4], after);

  // Bob deletes the text of the last line in the first column while Alice types in it.
  peers.pause();
  select(alice, 'Line3', 5);
  expect(alice.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
  select(bob, 'Line3', 0, 5);
  expect(bob.exec({ type: 'deleteText' }).ok).toBe(true);
  sync();
  peers.resume();
  await converge([5, 4], after);
  expect(alice.findMatches('Line3')).toHaveLength(0);
  expect(alice.findMatches('!')).toHaveLength(1);
  checkRemoteCaret();
});
