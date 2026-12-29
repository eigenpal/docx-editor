/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The tabs that open a body paragraph (w:tab, CT_Empty, ECMA-376 Part 1 §17.3.3.32) take the
// center and right stops of w:tabs (CT_Tabs, §17.3.1.38; w:tab, CT_TabStop, §17.3.1.37) in
// order, two on each line. The rule changes local layout only, so both editors and a reopened
// copy break the same lines after each edit.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt, type ParagraphFragmentRecord } from '@docx-editor.dev/core/layout';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { COMPAT_SETTING_URI } from '../../../../core/src/layout/compatibility/compatibility-profile.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, R, REL, W, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('leading-tabs-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

/** Tabs in two runs before a label, in a 468pt text area. */
const BODY =
  '<w:p><w:pPr><w:tabs><w:tab w:val="center" w:pos="4680"/><w:tab w:val="right" w:pos="9360"/>' +
  '</w:tabs></w:pPr><w:r><w:tab/><w:tab/></w:r><w:r><w:tab/><w:t>Page</w:t></w:r></w:p><w:p/>' +
  '<w:sectPr><w:pgSz w:w="12240" w:h="7200"/>' +
  '<w:pgMar w:top="720" w:bottom="720" w:left="1440" w:right="1440"/></w:sectPr>';
const SOURCE = zipDocument(BODY, {
  overrides:
    '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
  documentRels:
    `<Relationships xmlns="${REL}">` +
    `<Relationship Id="settings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
  extraXml: {
    'word/settings.xml':
      `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" ` +
      `w:uri="${COMPAT_SETTING_URI}" w:val="15"/></w:compat></w:settings>`,
  },
});

const linesOf = (editor: Editor) => {
  const first = editor.surface!.layout().pages[0]!.fragments[0] as ParagraphFragmentRecord;
  expect(first.kind).toBe('paragraph');
  return first.lines;
};
const geometry = (editor: Editor) =>
  linesOf(editor).map((line) => [line.box, line.spans.map((span) => [span.text, span.box])]);
const texts = (editor: Editor) =>
  linesOf(editor).map((line) => line.spans.map((span) => span.text).join(''));
/** The left and right end of the text after the tabs. */
const labelBounds = (editor: Editor) => {
  const spans = linesOf(editor)
    .at(-1)!
    .spans.filter((span) => span.text !== '\t');
  const last = spans.at(-1)!.box;
  return { left: spans[0]!.box.x, right: last.x + last.width };
};

test('concurrent edits beside opening tabs break the same lines in both editors', async () => {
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
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const converge = async (expected: readonly string[], stop: 'center' | 'right') => {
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
      expect(texts(editor)).toEqual([...expected]);
      expect(geometry(editor)).toEqual(geometry(alice));
      const bounds = labelBounds(editor);
      if (stop === 'center') expect((bounds.left + bounds.right) / 2).toBeCloseTo(234, 5);
      else expect(bounds.right).toBeCloseTo(468, 5);
    }
  };
  const select = (editor: Editor, anchor: number, head = anchor) => {
    const paragraphId = editor.surface!.session.paragraphIds()[0]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: anchor },
      head: { paragraphId, offset: head },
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

  await converge(['\t\t', '\tPage'], 'center');
  select(alice, 3);
  checkRemoteCaret();

  // Alice adds a tab while Bob types in the label.
  peers.pause();
  expect(alice.exec({ type: 'insertText', text: '\t' }).ok).toBe(true);
  select(bob, 7);
  expect(bob.exec({ type: 'insertText', text: 's' }).ok).toBe(true);
  sync();
  peers.resume();
  await converge(['\t\t', '\t\tPages'], 'right');
  checkRemoteCaret();
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await converge(['\t\t', '\tPages'], 'center');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await converge(['\t\t', '\t\tPages'], 'right');

  // Alice deletes the first three tabs while Bob types after them.
  peers.pause();
  select(alice, 0, 3);
  expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
  select(bob, 9);
  expect(bob.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
  sync();
  peers.resume();
  await converge(['\tPages!'], 'center');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await converge(['\t\t', '\t\tPages!'], 'right');
  checkRemoteCaret();
});
